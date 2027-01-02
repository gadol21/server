//! New receipts from Sumit (sumit.co.il) become income transactions.
//!
//! Sumit's API allows only about 250 calls a month, so the poller is frugal:
//! * it runs at fixed Israel-time slots (default once a day at 19:00, never later than 22:30),
//!   never at start-up and never in a retry loop: a failed poll waits for the next slot;
//! * a poll is one `documents/list` call (plus one `getdetails` call per *new* receipt, to learn
//!   its products), filtered by date and by receipt types, and everything already seen is skipped;
//! * every call is counted per month and refused once the limit (`SUMIT_MONTHLY_CALL_LIMIT`,
//!   default 240) is reached.
//!
//! A new receipt is imported as income (one transaction per business its products map to, the
//! rest in one without a business), the user is notified (in the app, and by web push when
//! configured) and every fetched receipt is cached in `sumit_receipts` and forwarded to the CRM
//! over the internal Docker network (`CRM_INTERNAL_URL`, optional `INTERNAL_SUMIT_SECRET`) so
//! both apps share this single quota-guarded Sumit poller.
//! Receipts are de-duplicated by Sumit's document id, both in the seen list and by the
//! `[sumit:<id>]` marker kept in the note of the imported transactions.
//!
//! Config (environment; the API key is a secret and is never logged or committed):
//! `SUMIT_API_KEY`, `SUMIT_COMPANY_ID`, optional `SUMIT_BASE_URL`, `SUMIT_POLL_HOURS` ("19"; several: "7,13,19"),
//! `SUMIT_MONTHLY_CALL_LIMIT`, `CRM_INTERNAL_URL`, `INTERNAL_SUMIT_SECRET`.

use std::collections::{BTreeMap, BTreeSet};

use anyhow::{anyhow, bail, Context, Result};
use async_trait::async_trait;
use chrono::{DateTime, Duration, NaiveDate, TimeZone, Utc};
use chrono_tz::Asia::Jerusalem;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::storage::{NewTransaction, Storage};

pub const STATE_KEY: &str = "sumit_state";
pub const CALLS_KEY: &str = "sumit_calls";
pub const NOTICES_KEY: &str = "sumit_notices";
pub const RECEIPTS_KEY: &str = "sumit_receipts";
pub const PRODUCTS_KEY: &str = "sumit_product_map";
pub const CUSTOMERS_KEY: &str = "sumit_customers";

const DEFAULT_BASE: &str = "https://api.sumit.co.il";
const DEFAULT_LIMIT: u32 = 240;
/// When the daily poll runs (Israel time) unless `SUMIT_POLL_HOURS` says otherwise.
pub const DEFAULT_HOUR: u32 = 19;
/// Credit documents (refunds): credit invoice (5), credit receipt (6), credit invoice-receipt
/// (7) and donation-receipt credit (14). Sumit does not say which receipt one undoes.
const CREDIT_TYPES: [i64; 4] = [5, 6, 7, 14];
/// Payment request (דרישת תשלום). Fetched in the same `documents/list` call with 0 extra
/// `getdetails` calls; never imported as budget income, only forwarded to the CRM.
pub const PAYMENT_REQUEST_TYPE: i64 = 13;
/// Everything a poll asks Sumit for: receipts (InvoiceAndReceipt 1, Receipt 2, DonationReceipt 4),
/// the credits, and payment requests (PaymentRequest 13).
const DOC_TYPES: [i64; 8] = [1, 2, 4, 5, 6, 7, 13, 14];
/// Sumit `/accounting/documents/list/` accepts up to 1000 records per page.
const LIST_PAGE_SIZE: usize = 1000;
/// How far back each poll looks by document date so backdated receipts are still returned;
/// `watermark`, `seen`, and `held` skip anything already processed.
const LOOKBACK_DAYS: i64 = 365;
const MAX_PAGES: usize = 3;
const MAX_SEEN: usize = 1500;
const MAX_NOTICES: usize = 30;
const MAX_RECEIPTS: usize = 200;

pub fn is_credit(doc: &DocSummary) -> bool {
    CREDIT_TYPES.contains(&doc.doc_type)
}

pub fn is_payment_request(doc: &DocSummary) -> bool {
    doc.doc_type == PAYMENT_REQUEST_TYPE
}

#[derive(Clone)]
pub struct Config {
    pub base_url: String,
    pub company_id: i64,
    api_key: String,
    pub monthly_limit: u32,
    pub hours: Vec<u32>,
}

impl std::fmt::Debug for Config {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Config")
            .field("base_url", &self.base_url)
            .field("company_id", &self.company_id)
            .field("api_key", &"<hidden>")
            .finish()
    }
}

impl Config {
    /// `None` when `SUMIT_API_KEY` is not set (the feature is off); an error when it is set
    /// without a usable `SUMIT_COMPANY_ID`.
    pub fn from_env() -> Result<Option<Config>> {
        let Some(api_key) = env_nonempty("SUMIT_API_KEY") else {
            return Ok(None);
        };
        let company_id = env_nonempty("SUMIT_COMPANY_ID")
            .ok_or_else(|| anyhow!("SUMIT_API_KEY is set but SUMIT_COMPANY_ID is not"))?
            .parse()
            .context("SUMIT_COMPANY_ID must be a number")?;
        let hours = match env_nonempty("SUMIT_POLL_HOURS") {
            Some(h) => parse_hours(&h)?,
            None => vec![DEFAULT_HOUR],
        };
        Ok(Some(Config {
            base_url: env_nonempty("SUMIT_BASE_URL").unwrap_or_else(|| DEFAULT_BASE.into()),
            company_id,
            api_key,
            monthly_limit: env_nonempty("SUMIT_MONTHLY_CALL_LIMIT")
                .and_then(|v| v.parse().ok())
                .unwrap_or(DEFAULT_LIMIT),
            hours,
        }))
    }
}

fn env_nonempty(k: &str) -> Option<String> {
    std::env::var(k).ok().filter(|v| !v.trim().is_empty())
}

/// "7,13,19" -> hours (0-22; nothing is polled after 22:30).
fn parse_hours(s: &str) -> Result<Vec<u32>> {
    let mut hours: Vec<u32> = s
        .split(',')
        .map(|h| {
            h.trim()
                .parse::<u32>()
                .context("SUMIT_POLL_HOURS: bad hour")
        })
        .collect::<Result<_>>()?;
    if hours.iter().any(|h| *h > 22) || hours.is_empty() {
        bail!("SUMIT_POLL_HOURS must be hours between 0 and 22");
    }
    hours.sort_unstable();
    hours.dedup();
    Ok(hours)
}

// ---------------------------------------------------------------------------------------------
// Schedule

/// The next poll slot strictly after `now`, at one of `hours` o'clock in Israel time.
pub fn next_slot(now: DateTime<Utc>, hours: &[u32]) -> DateTime<Utc> {
    let local_today = now.with_timezone(&Jerusalem).date_naive();
    for day in 0..3 {
        let date = local_today + Duration::days(day);
        for h in hours {
            let Some(at) = date.and_hms_opt(*h, 0, 0) else {
                continue;
            };
            if let Some(t) = Jerusalem.from_local_datetime(&at).earliest() {
                let t = t.with_timezone(&Utc);
                if t > now {
                    return t;
                }
            }
        }
    }
    now + Duration::hours(6)
}

/// Identifies a slot (Israel local date and hour) so a restart never polls it twice.
pub fn slot_key(slot: DateTime<Utc>) -> String {
    slot.with_timezone(&Jerusalem)
        .format("%Y-%m-%dT%H")
        .to_string()
}

// ---------------------------------------------------------------------------------------------
// Sumit API

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DocSummary {
    pub id: i64,
    pub number: Option<i64>,
    pub date: NaiveDate,
    pub customer: String,
    /// Value in shekels (`CompanyValue`, else `DocumentValue`).
    pub total: f64,
    pub doc_type: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DocItem {
    pub name: String,
    pub quantity: f64,
    pub total: f64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct DocDetails {
    pub items: Vec<DocItem>,
    pub customer_phone: Option<String>,
    pub customer_email: Option<String>,
    pub description: Option<String>,
}

pub struct ListPage {
    pub docs: Vec<DocSummary>,
    pub has_next: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CreatedDocument {
    pub doc_id: i64,
    pub doc_number: Option<i64>,
    pub customer_id: Option<i64>,
    pub document_download_url: Option<String>,
    pub document_payment_url: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateDocumentInput {
    pub payload: Value,
    pub doc_type: i64,
    pub date: String,
    pub customer: String,
    #[serde(default)]
    pub customer_phone: Option<String>,
    #[serde(default)]
    pub customer_email: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub is_draft: bool,
    pub total_shekels: f64,
    #[serde(default)]
    pub items: Vec<DocItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateDocumentResult {
    pub doc_id: i64,
    pub doc_number: Option<i64>,
    pub customer_id: Option<i64>,
    pub document_download_url: Option<String>,
    pub document_payment_url: Option<String>,
    pub calls_this_month: u32,
    pub monthly_limit: u32,
    pub budget_imported: bool,
    pub budget_held: bool,
    pub tx_ids: Vec<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SumitCustomer {
    pub id: i64,
    pub name: String,
    #[serde(default)]
    pub email: Option<String>,
    #[serde(default)]
    pub phone: Option<String>,
    #[serde(default)]
    pub company_number: Option<String>,
}

pub struct CustomerListPage {
    pub customers: Vec<SumitCustomer>,
    pub has_next: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct CustomerCache {
    pub updated_at: Option<String>,
    #[serde(default)]
    pub customers: Vec<SumitCustomer>,
}

#[async_trait]
pub trait SumitApi: Send + Sync {
    /// One page (index `page`) of receipts dated `from` through `to`.
    async fn list(&self, from: NaiveDate, to: NaiveDate, page: usize) -> Result<ListPage>;
    async fn items(&self, doc_id: i64) -> Result<Vec<DocItem>>;
    /// Full details of one document (items plus optional customer phone/email and description).
    async fn details(&self, doc_id: i64) -> Result<DocDetails> {
        Ok(DocDetails {
            items: self.items(doc_id).await?,
            ..DocDetails::default()
        })
    }
    /// Names of all the products (income items) of the account, in one call.
    async fn products(&self) -> Result<Vec<String>>;
    /// One page of customers from `/accounting/customers/list/`.
    async fn customers(&self, _page: usize) -> Result<CustomerListPage> {
        bail!("customers list is not implemented")
    }
    /// Issue a new accounting document via `/accounting/documents/create/`.
    async fn create_document(&self, _payload: Value) -> Result<CreatedDocument> {
        bail!("create_document is not implemented")
    }
}

pub struct HttpApi {
    cfg: Config,
    http: reqwest::Client,
}

impl HttpApi {
    pub fn new(cfg: Config) -> Self {
        let http = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(30))
            .build()
            .expect("http client");
        HttpApi { cfg, http }
    }

    /// One POST; no retry. Errors never include the request (which holds the key).
    async fn call(&self, path: &str, mut body: Value) -> Result<Value> {
        body["Credentials"] = json!({"CompanyID": self.cfg.company_id, "APIKey": self.cfg.api_key});
        let url = format!("{}{path}", self.cfg.base_url.trim_end_matches('/'));
        let resp = self
            .http
            .post(&url)
            .json(&body)
            .send()
            .await
            .map_err(|e| anyhow!("sumit request failed: {}", e.without_url()))?;
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        if !status.is_success() {
            bail!("sumit returned HTTP {status}");
        }
        let v: Value = serde_json::from_str(&text).context("sumit sent invalid JSON")?;
        check_status(&v)?;
        Ok(v)
    }
}

fn check_status(v: &Value) -> Result<()> {
    let ok = match &v["Status"] {
        Value::Number(n) => n.as_i64() == Some(0),
        Value::String(s) => s == "Success" || s == "0",
        _ => false,
    };
    if ok {
        return Ok(());
    }
    let msg = v["UserErrorMessage"]
        .as_str()
        .or_else(|| v["TechnicalErrorDetails"].as_str())
        .unwrap_or("unknown error");
    bail!("sumit error: {msg}")
}

fn parse_date(v: &Value) -> Option<NaiveDate> {
    NaiveDate::parse_from_str(v.as_str()?.get(..10)?, "%Y-%m-%d").ok()
}

/// Reads a Sumit document type, sent either as a number or as its name.
fn doc_type_of(v: &Value) -> i64 {
    match v {
        Value::Number(n) => n.as_i64().unwrap_or(-1),
        Value::String(s) => match s.as_str() {
            "InvoiceAndReceipt" => 1,
            "Receipt" => 2,
            "DonationReceipt" => 4,
            "CreditInvoice" => 5,
            "CreditReceipt" => 6,
            "CreditInvoiceAndReceipt" => 7,
            "PaymentRequest" => 13,
            "DonationReceiptCredit" | "CreditDonationReceipt" => 14,
            other => other.parse().unwrap_or(-1),
        },
        _ => -1,
    }
}

pub fn parse_list(v: &Value) -> ListPage {
    let data = &v["Data"];
    let docs = data["Documents"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default()
        .iter()
        .filter_map(|d| {
            Some(DocSummary {
                id: d["DocumentID"].as_i64()?,
                number: d["DocumentNumber"].as_i64(),
                date: parse_date(&d["Date"])?,
                customer: d["CustomerName"].as_str().unwrap_or("").trim().to_string(),
                total: d["CompanyValue"]
                    .as_f64()
                    .or_else(|| d["DocumentValue"].as_f64())?,
                doc_type: doc_type_of(&d["Type"]),
            })
        })
        .collect();
    ListPage {
        docs,
        has_next: data["HasNextPage"].as_bool().unwrap_or(false),
    }
}

pub fn parse_products(v: &Value) -> Vec<String> {
    v["Data"]["IncomeItems"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default()
        .iter()
        .filter_map(|i| i["Name"].as_str())
        .map(|n| n.trim().to_string())
        .filter(|n| !n.is_empty())
        .collect()
}

pub fn parse_items(v: &Value) -> Vec<DocItem> {
    v["Data"]["Items"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default()
        .iter()
        .map(|i| {
            let name = i["Item"]["Name"]
                .as_str()
                .or_else(|| i["Description"].as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            let quantity = i["Quantity"].as_f64().unwrap_or(1.0);
            let total = i["TotalPrice"]
                .as_f64()
                .or_else(|| i["UnitPrice"].as_f64().map(|p| p * quantity))
                .unwrap_or(0.0);
            DocItem {
                name,
                quantity,
                total,
            }
        })
        .collect()
}

fn non_empty_str(v: &Value) -> Option<String> {
    v.as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

pub fn parse_details(v: &Value) -> DocDetails {
    let data = &v["Data"];
    let cust = &data["Customer"];
    let customer_phone = non_empty_str(&cust["Phone"])
        .or_else(|| non_empty_str(&cust["Mobile"]))
        .or_else(|| non_empty_str(&data["CustomerPhone"]));
    let customer_email = non_empty_str(&cust["EmailAddress"])
        .or_else(|| non_empty_str(&cust["Email"]))
        .or_else(|| non_empty_str(&data["CustomerEmail"]));
    let description = non_empty_str(&data["DocumentDescription"])
        .or_else(|| non_empty_str(&data["Description"]))
        .or_else(|| non_empty_str(&data["Comments"]));
    DocDetails {
        items: parse_items(v),
        customer_phone,
        customer_email,
        description,
    }
}

pub fn parse_created_document(v: &Value) -> Result<CreatedDocument> {
    let data = &v["Data"];
    let doc_id = data["DocumentID"]
        .as_i64()
        .ok_or_else(|| anyhow!("sumit response missing Data.DocumentID"))?;
    Ok(CreatedDocument {
        doc_id,
        doc_number: data["DocumentNumber"].as_i64(),
        customer_id: data["CustomerID"].as_i64(),
        document_download_url: non_empty_str(&data["DocumentDownloadURL"]),
        document_payment_url: non_empty_str(&data["DocumentPaymentURL"]),
    })
}

pub fn parse_customers(v: &Value) -> CustomerListPage {
    let data = &v["Data"];
    let customers = data["Customers"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default()
        .iter()
        .filter_map(|c| {
            let id = c["ID"].as_i64()?;
            let name = c["Name"].as_str().unwrap_or("").trim().to_string();
            if name.is_empty() {
                return None;
            }
            Some(SumitCustomer {
                id,
                name,
                email: non_empty_str(&c["EmailAddress"]).or_else(|| non_empty_str(&c["Email"])),
                phone: non_empty_str(&c["Phone"]).or_else(|| non_empty_str(&c["Mobile"])),
                company_number: non_empty_str(&c["CompanyNumber"]),
            })
        })
        .collect();
    CustomerListPage {
        customers,
        has_next: data["HasNextPage"].as_bool().unwrap_or(false),
    }
}

fn list_request_body(from: NaiveDate, to: NaiveDate, page: usize) -> Value {
    json!({
        "DocumentTypes": DOC_TYPES,
        "DateFrom": format!("{from}T00:00:00"),
        "DateTo": format!("{to}T23:59:59"),
        "IncludeDrafts": false,
        "Paging": {"StartIndex": page * LIST_PAGE_SIZE, "PageSize": LIST_PAGE_SIZE},
    })
}
#[async_trait]
impl SumitApi for HttpApi {
    async fn list(&self, from: NaiveDate, to: NaiveDate, page: usize) -> Result<ListPage> {
        let v = self
            .call(
                "/accounting/documents/list/",
                list_request_body(from, to, page),
            )
            .await?;
        Ok(parse_list(&v))
    }

    async fn items(&self, doc_id: i64) -> Result<Vec<DocItem>> {
        Ok(self.details(doc_id).await?.items)
    }

    async fn details(&self, doc_id: i64) -> Result<DocDetails> {
        let v = self
            .call(
                "/accounting/documents/getdetails/",
                json!({"DocumentID": doc_id}),
            )
            .await?;
        Ok(parse_details(&v))
    }

    async fn products(&self) -> Result<Vec<String>> {
        let v = self
            .call(
                "/accounting/incomeitems/list/",
                json!({"Paging": {"StartIndex": 0, "PageSize": 1000}}),
            )
            .await?;
        Ok(parse_products(&v))
    }

    async fn customers(&self, page: usize) -> Result<CustomerListPage> {
        let v = self
            .call(
                "/accounting/customers/list/",
                json!({"Paging": {"StartIndex": page * 1000, "PageSize": 1000}}),
            )
            .await?;
        Ok(parse_customers(&v))
    }

    async fn create_document(&self, payload: Value) -> Result<CreatedDocument> {
        let v = self.call("/accounting/documents/create/", payload).await?;
        parse_created_document(&v)
    }
}

// ---------------------------------------------------------------------------------------------
// Persistent state (kept in app settings; each value is small JSON)

#[derive(Serialize, Deserialize, Default, Clone, Debug)]
pub struct State {
    /// Sumit document ids already imported.
    #[serde(default)]
    pub seen: Vec<i64>,
    /// Date of the newest receipt seen (kept for backwards compatibility with saved state).
    pub last_date: Option<String>,
    /// Highest Sumit document id that was already looked at: only newer receipts are imported.
    /// Unset until the first successful poll, which only records it (a baseline).
    pub watermark: Option<i64>,
    pub last_slot: Option<String>,
    pub last_poll_at: Option<String>,
    pub last_error: Option<String>,
    /// Failed detail fetches per document: after two, it is imported without product details.
    #[serde(default)]
    pub failures: BTreeMap<i64, u32>,
    /// Product names seen on receipts (for the mapping screen).
    #[serde(default)]
    pub products: BTreeSet<String>,
    /// Receipts that could not be imported yet because a product has no income sub-category to
    /// go to. They are retried (without calling Sumit) whenever the mapping changes.
    #[serde(default)]
    pub held: BTreeMap<i64, Held>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Held {
    pub doc: DocSummary,
    pub items: Vec<DocItem>,
    /// Products that have no usable category.
    pub need: Vec<String>,
}

/// An imported transaction must be on a category with no sub-categories of its own: a
/// category that has sub-categories only groups them.
#[derive(Debug)]
pub struct NeedsCategory(pub Vec<String>);

impl std::fmt::Display for NeedsCategory {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "no income sub-category set for: {}", self.0.join(", "))
    }
}

impl std::error::Error for NeedsCategory {}

/// Is `id` an income category that transactions may be put on (it has no sub-categories)?
pub fn is_usable_category(cats: &[crate::storage::Category], id: i64) -> bool {
    cats.iter().any(|c| c.id == id && c.is_income) && !cats.iter().any(|c| c.parent_id == Some(id))
}

#[derive(Serialize, Deserialize, Default, Clone, Debug)]
pub struct Calls {
    pub month: String,
    pub n: u32,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Notice {
    pub id: i64,
    pub at: String,
    pub title: String,
    pub body: String,
    pub tx_ids: Vec<i64>,
    pub read: bool,
}

/// Cached Sumit document (receipt or credit note) kept in `sumit_receipts` so the CRM can
/// reconcile payments and update the Income Google Sheet without spending extra Sumit API calls.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ReceiptRecord {
    pub doc_id: i64,
    pub number: Option<i64>,
    pub date: String,
    pub customer: String,
    pub total_agorot: i64,
    #[serde(default)]
    pub doc_type: i64,
    #[serde(default)]
    pub is_credit: bool,
    #[serde(default)]
    pub customer_phone: Option<String>,
    #[serde(default)]
    pub customer_email: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    pub items: Vec<RecordItem>,
    #[serde(default)]
    pub tx_ids: Vec<i64>,
    #[serde(default, alias = "sheet_sent")]
    pub crm_sent: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct RecordItem {
    pub name: String,
    pub quantity: f64,
    pub total: f64,
    pub business_id: Option<i64>,
}

pub async fn load<T: for<'de> Deserialize<'de> + Default>(
    db: &dyn Storage,
    key: &str,
) -> Result<T> {
    Ok(match db.get_setting(key).await? {
        Some(s) => serde_json::from_str(&s).with_context(|| format!("bad setting {key}"))?,
        None => T::default(),
    })
}

pub async fn save<T: Serialize>(db: &dyn Storage, key: &str, v: &T) -> Result<()> {
    db.set_setting(key, &serde_json::to_string(v)?).await
}

/// Where a Sumit product goes: its business and its income category (either may be unset; an
/// unset category means the default one).
#[derive(Serialize, Clone, Copy, Debug, Default, PartialEq)]
pub struct ProductRule {
    pub business_id: Option<i64>,
    pub category_id: Option<i64>,
}

impl<'de> Deserialize<'de> for ProductRule {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        // Earlier versions stored just the business id.
        #[derive(Deserialize)]
        #[serde(untagged)]
        enum Raw {
            Business(i64),
            Rule {
                business_id: Option<i64>,
                category_id: Option<i64>,
            },
        }
        Ok(match Raw::deserialize(d)? {
            Raw::Business(b) => ProductRule {
                business_id: Some(b),
                category_id: None,
            },
            Raw::Rule {
                business_id,
                category_id,
            } => ProductRule {
                business_id,
                category_id,
            },
        })
    }
}

/// Product name (lower-cased) -> its rule.
pub async fn product_map(db: &dyn Storage) -> Result<BTreeMap<String, ProductRule>> {
    load(db, PRODUCTS_KEY).await
}

pub fn product_key(name: &str) -> String {
    name.trim().to_lowercase()
}

fn month_of(now: DateTime<Utc>) -> String {
    now.with_timezone(&Jerusalem).format("%Y-%m").to_string()
}

/// Count one API call against the month's budget; refuses once the limit is reached.
async fn spend_call(db: &dyn Storage, limit: u32, now: DateTime<Utc>) -> Result<()> {
    let month = month_of(now);
    let mut c: Calls = load(db, CALLS_KEY).await?;
    if c.month != month {
        c = Calls { month, n: 0 };
    }
    if c.n >= limit {
        bail!("Sumit monthly call limit reached ({limit}); not calling until next month");
    }
    c.n += 1;
    save(db, CALLS_KEY, &c).await
}

pub async fn calls_this_month(db: &dyn Storage, now: DateTime<Utc>) -> Result<u32> {
    let c: Calls = load(db, CALLS_KEY).await?;
    Ok(if c.month == month_of(now) { c.n } else { 0 })
}

// ---------------------------------------------------------------------------------------------
// Import

/// Split a receipt's total over the groups its products fall in (business and category). Each
/// group's share of the total is proportional to its products' prices (which may exclude VAT);
/// the last group takes the remainder so the parts add up exactly. The `plain` group (no
/// business, the default category) comes last.
pub fn split_total<K: Ord + Copy>(
    total_agorot: i64,
    items: &[(K, f64)],
    plain: K,
) -> Vec<(K, i64)> {
    let mut groups: BTreeMap<K, f64> = BTreeMap::new();
    for (k, v) in items {
        *groups.entry(*k).or_default() += v.max(0.0);
    }
    if groups.is_empty() {
        return vec![(plain, total_agorot)];
    }
    let sum: f64 = groups.values().sum();
    let mut order: Vec<K> = groups.keys().filter(|k| **k != plain).copied().collect();
    if groups.contains_key(&plain) {
        order.push(plain);
    }
    let mut out = Vec::new();
    let mut left = total_agorot;
    for (i, k) in order.iter().enumerate() {
        let part = if i + 1 == order.len() {
            left
        } else if sum > 0.0 {
            (total_agorot as f64 * groups[k] / sum).round() as i64
        } else {
            total_agorot / order.len() as i64
        };
        left -= part;
        out.push((*k, part));
    }
    out.retain(|(_, a)| *a != 0);
    if out.is_empty() {
        out.push((plain, total_agorot));
    }
    out
}

/// (business, category) a product's money goes to.
pub type Group = (Option<i64>, Option<i64>);

pub fn marker(doc_id: i64) -> String {
    format!("[sumit:{doc_id}]")
}

fn to_agorot(shekels: f64) -> i64 {
    (shekels * 100.0).round() as i64
}

#[derive(Debug, Default)]
pub struct Imported {
    pub tx_ids: Vec<i64>,
    pub record: Option<ReceiptRecord>,
}

/// Create the income transaction(s) of one receipt. A refund (credit document) is the same
/// with negative amounts, on its products' income categories: a negative income. Does nothing if a transaction carrying the
/// receipt's marker already exists (a crash between import and bookkeeping).
pub async fn import_receipt(
    db: &dyn Storage,
    doc: &DocSummary,
    items: &[DocItem],
    map: &BTreeMap<String, ProductRule>,
) -> Result<Imported> {
    let mark = marker(doc.id);
    let existing: Vec<i64> = db
        .list_transactions()
        .await?
        .into_iter()
        .filter(|t| t.note.contains(&mark))
        .map(|t| t.id)
        .collect();
    if !existing.is_empty() {
        return Ok(Imported {
            tx_ids: existing,
            record: None,
        });
    }
    let credit = is_credit(doc);
    let sign: i64 = if credit { -1 } else { 1 };
    let total = to_agorot(doc.total.abs());
    if total <= 0 {
        bail!("receipt {} has no amount", doc.id);
    }
    let known = db.list_businesses().await?;
    let cats = db.list_categories().await?;
    let usable = |c: i64| is_usable_category(&cats, c);
    let rule_of = |name: &str| {
        let r = map.get(&product_key(name)).copied().unwrap_or_default();
        (
            r.business_id.filter(|b| known.iter().any(|k| k.id == *b)),
            r.category_id.filter(|c| usable(*c)),
        )
    };
    // Every product needs its own income sub-category; a receipt without products has none.
    let missing: Vec<String> = if items.is_empty() {
        vec![String::new()]
    } else {
        items
            .iter()
            .filter(|i| rule_of(&i.name).1.is_none())
            .map(|i| i.name.clone())
            .collect()
    };
    if !missing.is_empty() {
        return Err(NeedsCategory(missing).into());
    }
    let biz_of = |name: &str| rule_of(name).0;
    let priced: Vec<(Group, f64)> = items
        .iter()
        .map(|i| (rule_of(&i.name), i.total.abs()))
        .collect();
    let parts = split_total(total, &priced, (None, None));
    let date = doc.date.format("%Y-%m-%d").to_string();
    let mut tx_ids = Vec::new();
    for ((b, cat), amount) in &parts {
        let mut note = format!(
            "{} {}",
            if credit { "זיכוי" } else { "קבלה" },
            doc.number.unwrap_or(doc.id)
        );
        if !doc.customer.is_empty() {
            note.push_str(&format!(" – {}", doc.customer));
        }
        let what: Vec<&str> = items
            .iter()
            .filter(|i| rule_of(&i.name) == (*b, *cat) && !i.name.is_empty())
            .map(|i| i.name.as_str())
            .collect();
        if !what.is_empty() {
            note.push_str(&format!(": {}", what.join(" | ")));
        }
        note.push(' ');
        note.push_str(&mark);
        let id = db
            .create_transaction(&NewTransaction {
                date: date.clone(),
                amount_agorot: *amount * sign,
                category_id: *cat,
                payment_method_id: None,
                note,
            })
            .await?;
        if let Some(b) = b {
            db.set_transactions_business(&[id], Some(*b)).await?;
        }
        tx_ids.push(id);
    }
    let record = ReceiptRecord {
        doc_id: doc.id,
        number: doc.number,
        date,
        customer: doc.customer.clone(),
        total_agorot: total * sign,
        doc_type: doc.doc_type,
        is_credit: credit,
        customer_phone: None,
        customer_email: None,
        description: None,
        items: items
            .iter()
            .map(|i| RecordItem {
                name: i.name.clone(),
                quantity: i.quantity,
                total: i.total,
                business_id: biz_of(&i.name),
            })
            .collect(),
        tx_ids: tx_ids.clone(),
        crm_sent: false,
    };
    Ok(Imported {
        tx_ids,
        record: Some(record),
    })
}

fn build_receipt_record(
    doc: &DocSummary,
    details: &DocDetails,
    tx_ids: Vec<i64>,
    biz_of: impl Fn(&str) -> Option<i64>,
) -> ReceiptRecord {
    let credit = is_credit(doc);
    let sign: i64 = if credit { -1 } else { 1 };
    let total = to_agorot(doc.total.abs());
    ReceiptRecord {
        doc_id: doc.id,
        number: doc.number,
        date: doc.date.format("%Y-%m-%d").to_string(),
        customer: doc.customer.clone(),
        total_agorot: total * sign,
        doc_type: doc.doc_type,
        is_credit: credit,
        customer_phone: details.customer_phone.clone(),
        customer_email: details.customer_email.clone(),
        description: details.description.clone(),
        items: details
            .items
            .iter()
            .map(|i| RecordItem {
                name: i.name.clone(),
                quantity: i.quantity,
                total: i.total,
                business_id: biz_of(&i.name),
            })
            .collect(),
        tx_ids,
        crm_sent: false,
    }
}

fn upsert_receipt_record(recs: &mut Vec<ReceiptRecord>, incoming: ReceiptRecord) {
    if let Some(existing) = recs.iter_mut().find(|r| r.doc_id == incoming.doc_id) {
        if !incoming.tx_ids.is_empty() {
            existing.tx_ids = incoming.tx_ids;
        }
        if !incoming.items.is_empty() {
            existing.items = incoming.items;
        }
        if existing.customer_phone.is_none() {
            existing.customer_phone = incoming.customer_phone;
        }
        if existing.customer_email.is_none() {
            existing.customer_email = incoming.customer_email;
        }
        if existing.description.is_none() {
            existing.description = incoming.description;
        }
    } else {
        recs.push(incoming);
    }
}

// ---------------------------------------------------------------------------------------------
// CRM forwarding (single shared Sumit poller)

/// Push a batch of cached receipts to the CRM over the internal Docker network.
/// Returns `Ok(true)` when CRM accepted the batch, `Ok(false)` when `CRM_INTERNAL_URL` is unset.
pub async fn push_receipts_to_crm(
    crm_url: &str,
    secret: Option<&str>,
    batch: &[ReceiptRecord],
) -> Result<bool> {
    if batch.is_empty() {
        return Ok(true);
    }
    let url = format!(
        "{}/api/internal/sumit/receipts",
        crm_url.trim_end_matches('/')
    );
    let http = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(60))
        .build()
        .context("building CRM http client")?;
    let mut req = http.post(&url).json(&json!({ "receipts": batch }));
    if let Some(s) = secret.filter(|s| !s.is_empty()) {
        req = req.header("X-Internal-Secret", s);
    }
    let resp = req
        .send()
        .await
        .map_err(|e| anyhow!("CRM push failed: {}", e.without_url()))?;
    let status = resp.status();
    if !status.is_success() {
        let body = resp.text().await.unwrap_or_default();
        let detail = serde_json::from_str::<Value>(&body)
            .ok()
            .and_then(|v| v["error"].as_str().map(str::to_string))
            .unwrap_or_else(|| body.chars().take(200).collect());
        if detail.is_empty() {
            bail!("CRM returned HTTP {status}");
        }
        bail!("CRM returned HTTP {status}: {detail}");
    }
    Ok(true)
}

/// Forward every receipt not yet delivered to CRM; failures stay queued for the next poll or
/// for CRM to pull via `GET /api/internal/sumit/receipts`.
async fn flush_crm_receipts(recs: &mut [ReceiptRecord]) {
    let Some(crm_url) = env_nonempty("CRM_INTERNAL_URL") else {
        return;
    };
    let secret = env_nonempty("INTERNAL_SUMIT_SECRET");
    let unsent: Vec<ReceiptRecord> = recs.iter().filter(|r| !r.crm_sent).cloned().collect();
    if unsent.is_empty() {
        return;
    }
    match push_receipts_to_crm(&crm_url, secret.as_deref(), &unsent).await {
        Ok(true) => {
            let sent_ids: BTreeSet<i64> = unsent.iter().map(|r| r.doc_id).collect();
            for r in recs.iter_mut() {
                if sent_ids.contains(&r.doc_id) {
                    r.crm_sent = true;
                }
            }
            tracing::info!("sumit: forwarded {} receipt(s) to CRM", unsent.len());
        }
        Ok(false) => {}
        Err(e) => {
            tracing::warn!(
                "sumit: forwarding {} receipt(s) to CRM failed: {e:#}",
                unsent.len()
            );
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Polling

#[derive(Debug, Default, Serialize)]
pub struct PollSummary {
    /// The first poll: existing receipts were only noted, nothing was imported.
    pub baseline: bool,
    /// Receipts newly put on hold for want of a usable category.
    pub held: usize,
    pub new_receipts: usize,
    /// Credit documents imported as negative income.
    pub refunds: usize,
    /// Payment requests (דרישות תשלום) cached and forwarded to CRM with 0 extra `getdetails` calls.
    pub payment_requests: usize,
    pub transactions: usize,
    pub calls: u32,
}

/// Look for receipts that were not seen yet and import them. `now` decides the date window and
/// the month's call budget. Never retries: an error ends the poll.
pub async fn poll_once(
    db: &dyn Storage,
    api: &dyn SumitApi,
    cfg: &Config,
    now: DateTime<Utc>,
) -> Result<PollSummary> {
    retry_held(db, now).await?;
    let mut state: State = load(db, STATE_KEY).await?;
    let today = now.with_timezone(&Jerusalem).date_naive();
    let baseline = state.watermark.is_none() && state.seen.is_empty();
    if state.watermark.is_none() {
        // Receipts imported before the watermark existed.
        state.watermark = state.seen.iter().max().copied();
    }
    // Look back a full year by document date so backdated receipts are returned (with
    // PageSize 1000, this stays a single API call for most accounts). `watermark`, `seen`,
    // and `held` skip documents already looked at.
    let from = today - Duration::days(LOOKBACK_DAYS);
    let result = run_poll(
        db,
        api,
        cfg,
        now,
        &mut state,
        Window {
            baseline,
            from,
            to: today + Duration::days(1),
        },
    )
    .await;
    state.last_poll_at = Some(now.to_rfc3339());
    state.last_error = result.as_ref().err().map(|e| format!("{e:#}"));
    state.seen.sort_unstable();
    if state.seen.len() > MAX_SEEN {
        let cut = state.seen.len() - MAX_SEEN;
        state.seen.drain(..cut);
    }
    save(db, STATE_KEY, &state).await?;
    result
}

/// Which receipts a poll asks Sumit for.
struct Window {
    /// First poll: only record where things stand.
    baseline: bool,
    from: NaiveDate,
    to: NaiveDate,
}

async fn run_poll(
    db: &dyn Storage,
    api: &dyn SumitApi,
    cfg: &Config,
    now: DateTime<Utc>,
    state: &mut State,
    window: Window,
) -> Result<PollSummary> {
    let Window { baseline, from, to } = window;
    let mut summary = PollSummary::default();
    let mut docs: Vec<DocSummary> = Vec::new();
    for page in 0..MAX_PAGES {
        spend_call(db, cfg.monthly_limit, now).await?;
        summary.calls += 1;
        let p = api.list(from, to, page).await?;
        docs.extend(p.docs);
        if !p.has_next {
            break;
        }
    }
    let receipts: Vec<DocSummary> = docs
        .into_iter()
        .filter(|d| DOC_TYPES.contains(&d.doc_type))
        .collect();
    if baseline {
        // First poll: remember where things stand, import nothing.
        state.watermark = Some(receipts.iter().map(|d| d.id).max().unwrap_or(0));
        state.last_date = receipts.iter().map(|d| d.date.to_string()).max();
        summary.baseline = true;
        // Learn the products now, so they can be mapped before the first receipt arrives.
        // One call; the baseline stands even if it fails.
        if spend_call(db, cfg.monthly_limit, now).await.is_ok() {
            summary.calls += 1;
            match api.products().await {
                Ok(names) => state.products.extend(names),
                Err(e) => tracing::warn!("sumit: listing products failed: {e:#}"),
            }
        }
        return Ok(summary);
    }
    let seen: BTreeSet<i64> = state.seen.iter().copied().collect();
    let watermark = state.watermark.unwrap_or(0);
    let mut fresh: Vec<DocSummary> = receipts
        .into_iter()
        .filter(|d| d.id > watermark && !seen.contains(&d.id) && !state.held.contains_key(&d.id))
        .collect();
    fresh.sort_by_key(|d| d.id);
    fresh.dedup_by_key(|d| d.id);
    let mut recs: Vec<ReceiptRecord> = load(db, RECEIPTS_KEY).await?;
    let mut notices: Vec<Notice> = load(db, NOTICES_KEY).await?;
    let mut failed: Option<anyhow::Error> = None;
    for doc in fresh {
        if is_payment_request(&doc) {
            // Payment requests carry customer name, date, and amount in `documents/list` already:
            // skip `getdetails` (0 extra Sumit API calls) and never import as budget income.
            let id = doc.id;
            let d = doc.date.to_string();
            if state.last_date.as_deref().is_none_or(|l| l < d.as_str()) {
                state.last_date = Some(d);
            }
            state.seen.push(id);
            state.watermark = state.watermark.max(Some(id));
            let rec = build_receipt_record(&doc, &DocDetails::default(), Vec::new(), |_| None);
            upsert_receipt_record(&mut recs, rec);
            summary.payment_requests += 1;
            continue;
        }
        if let Err(e) = spend_call(db, cfg.monthly_limit, now).await {
            failed = Some(e);
            break;
        }
        summary.calls += 1;
        let details = match api.details(doc.id).await {
            Ok(d) => d,
            Err(e) => {
                *state.failures.entry(doc.id).or_default() += 1;
                failed = Some(e.context(format!("details of receipt {}", doc.id)));
                break;
            }
        };
        state.failures.remove(&doc.id);
        let id = doc.id;
        let credit = is_credit(&doc);
        let done = match settle_doc(db, state, doc, details, now, &mut recs, &mut notices).await {
            Ok(d) => d,
            Err(e) => {
                failed = Some(e.context(format!("settling receipt {id}")));
                break;
            }
        };
        // Looked at (imported or held): the next poll starts after it.
        state.watermark = state.watermark.max(Some(id));
        if done.is_none() {
            summary.held += 1;
        }
        if let Some(n) = done {
            if credit {
                summary.refunds += 1;
            } else {
                summary.new_receipts += 1;
            }
            summary.transactions += n;
        }
    }
    persist_lists(db, &mut recs, &mut notices).await?;
    match failed {
        Some(e) => Err(e),
        None => Ok(summary),
    }
}

/// Import one receipt whose details are known, or hold it if it has nowhere valid to go.
/// Returns the number of transactions made (`None` when held).
async fn settle_doc(
    db: &dyn Storage,
    state: &mut State,
    doc: DocSummary,
    details: DocDetails,
    now: DateTime<Utc>,
    recs: &mut Vec<ReceiptRecord>,
    notices: &mut Vec<Notice>,
) -> Result<Option<usize>> {
    let map = product_map(db).await?;
    let items = details.items.clone();
    for i in &items {
        if !i.name.is_empty() {
            state.products.insert(i.name.clone());
        }
    }
    match import_receipt(db, &doc, &items, &map).await {
        Ok(imported) => {
            state.held.remove(&doc.id);
            state.seen.push(doc.id);
            let d = doc.date.to_string();
            if state.last_date.as_deref().is_none_or(|l| l < d.as_str()) {
                state.last_date = Some(d);
            }
            let n = imported.tx_ids.len();
            if let Some(mut r) = imported.record {
                r.customer_phone = details.customer_phone;
                r.customer_email = details.customer_email;
                r.description = details.description;
                upsert_receipt_record(recs, r);
            }
            let unmapped = items
                .iter()
                .any(|i| !map.contains_key(&product_key(&i.name)));
            notices.push(Notice {
                id: doc.id,
                at: now.to_rfc3339(),
                title: if is_credit(&doc) {
                    format!("התקבל זיכוי: ₪{:.2}", doc.total.abs())
                } else {
                    format!("התקבלה קבלה חדשה: ₪{:.2}", doc.total)
                },
                body: notice_body(&doc, &items, unmapped),
                tx_ids: imported.tx_ids,
                read: false,
            });
            Ok(Some(n))
        }
        Err(e) => match e.downcast::<NeedsCategory>() {
            Ok(NeedsCategory(need)) => {
                // Still cache the receipt for CRM forwarding even while held for budget category mapping.
                let rec = build_receipt_record(&doc, &details, Vec::new(), |name| {
                    map.get(&product_key(name)).and_then(|r| r.business_id)
                });
                upsert_receipt_record(recs, rec);
                if !state.held.contains_key(&doc.id) {
                    let what: Vec<&str> = need
                        .iter()
                        .map(String::as_str)
                        .filter(|n| !n.is_empty())
                        .collect();
                    notices.push(Notice {
                        id: doc.id,
                        at: now.to_rfc3339(),
                        title: format!(
                            "{} לסיווג: ₪{:.2}",
                            if is_credit(&doc) {
                                "זיכוי ממתין"
                            } else {
                                "קבלה ממתינה"
                            },
                            doc.total.abs()
                        ),
                        body: format!(
                            "{}הגדירו תת-קטגוריית הכנסה {} ב\"קבלות מ-Sumit\" והקבלה תיובא",
                            if doc.customer.is_empty() {
                                String::new()
                            } else {
                                format!("{} · ", doc.customer)
                            },
                            if what.is_empty() {
                                "הקבלה ללא פירוט מוצרים".to_string()
                            } else {
                                format!("למוצרים: {}", what.join(", "))
                            },
                        ),
                        tx_ids: Vec::new(),
                        read: false,
                    });
                }
                state.held.insert(doc.id, Held { doc, items, need });
                Ok(None)
            }
            Err(e) => Err(e),
        },
    }
}

async fn persist_lists(
    db: &dyn Storage,
    recs: &mut Vec<ReceiptRecord>,
    notices: &mut Vec<Notice>,
) -> Result<()> {
    flush_crm_receipts(recs).await;
    if recs.len() > MAX_RECEIPTS {
        // Keep the unsent ones; drop the oldest sent ones.
        let mut excess = recs.len() - MAX_RECEIPTS;
        recs.retain(|r| {
            if excess > 0 && r.crm_sent {
                excess -= 1;
                false
            } else {
                true
            }
        });
    }
    if notices.len() > MAX_NOTICES {
        let cut = notices.len() - MAX_NOTICES;
        notices.drain(..cut);
    }
    save(db, RECEIPTS_KEY, recs).await?;
    save(db, NOTICES_KEY, notices).await
}

/// Try the held receipts again with the current mapping. Makes no Sumit calls. Returns how
/// many were imported.
pub async fn retry_held(db: &dyn Storage, now: DateTime<Utc>) -> Result<usize> {
    crate::oplog::as_sync(retry_held_inner(db, now)).await
}

async fn retry_held_inner(db: &dyn Storage, now: DateTime<Utc>) -> Result<usize> {
    let mut state: State = load(db, STATE_KEY).await?;
    if state.held.is_empty() {
        return Ok(0);
    }
    let mut recs: Vec<ReceiptRecord> = load(db, RECEIPTS_KEY).await?;
    let mut notices: Vec<Notice> = load(db, NOTICES_KEY).await?;
    let held: Vec<Held> = state.held.values().cloned().collect();
    let already = notices.len();
    let mut done = 0;
    for h in held {
        let details = DocDetails {
            items: h.items,
            ..DocDetails::default()
        };
        if settle_doc(db, &mut state, h.doc, details, now, &mut recs, &mut notices)
            .await?
            .is_some()
        {
            done += 1;
        }
    }
    let news = notices[already.min(notices.len())..].to_vec();
    persist_lists(db, &mut recs, &mut notices).await?;
    save(db, STATE_KEY, &state).await?;
    if done > 0 {
        crate::push::notify_all(db, &push_message(&news)).await;
    }
    Ok(done)
}

/// The notification for notices that just came in: the one notice as it is, or a sum-up with a line for each.
fn push_message(news: &[Notice]) -> crate::push::Message {
    let (title, body) = match news {
        [] => ("התקבלה קבלה חדשה".to_string(), String::new()),
        [n] => (n.title.clone(), n.body.clone()),
        _ => {
            let held = news.iter().filter(|n| n.title.contains("ממתי")).count();
            let refunds = news
                .iter()
                .filter(|n| !n.title.contains("ממתי") && n.title.contains("זיכוי"))
                .count();
            let receipts = news.len() - held - refunds;
            let mut parts: Vec<String> = Vec::new();
            match receipts {
                0 => {}
                1 => parts.push("קבלה חדשה".into()),
                n => parts.push(format!("{n} קבלות חדשות")),
            }
            match refunds {
                0 => {}
                1 => parts.push("זיכוי".into()),
                n => parts.push(format!("{n} זיכויים")),
            }
            if held > 0 {
                parts.push(format!("{held} ממתינים לסיווג"));
            }
            let mut lines: Vec<String> = news.iter().take(5).map(|n| n.title.clone()).collect();
            if news.len() > 5 {
                lines.push(format!("ועוד {}", news.len() - 5));
            }
            (parts.join(", "), lines.join("\n"))
        }
    };
    crate::push::Message {
        title,
        body,
        tag: "sumit-receipt".into(),
        url: "/?action=sumit".into(),
    }
}

fn notice_body(doc: &DocSummary, items: &[DocItem], unmapped: bool) -> String {
    let mut parts: Vec<String> = Vec::new();
    if !doc.customer.is_empty() {
        parts.push(doc.customer.clone());
    }
    let names: Vec<&str> = items
        .iter()
        .map(|i| i.name.as_str())
        .filter(|n| !n.is_empty())
        .collect();
    if !names.is_empty() {
        parts.push(names.join(", "));
    }
    let mut s = parts.join(" · ");
    if unmapped {
        s.push_str(" (יש מוצרים ללא עסק)");
    }
    s
}

/// Runs forever: wakes at each slot and polls, then tells subscribed devices.
pub async fn run_scheduler(db: std::sync::Arc<dyn Storage>, cfg: Config) {
    let api = HttpApi::new(cfg.clone());
    tracing::info!("sumit: polling at {:?} Israel time", cfg.hours);
    loop {
        let slot = next_slot(Utc::now(), &cfg.hours);
        let wait = (slot - Utc::now()).to_std().unwrap_or_default();
        tokio::time::sleep(wait).await;
        let key = slot_key(slot);
        match load::<State>(db.as_ref(), STATE_KEY).await {
            Ok(s) if s.last_slot.as_deref() == Some(key.as_str()) => continue,
            Ok(mut s) => {
                s.last_slot = Some(key);
                if let Err(e) = save(db.as_ref(), STATE_KEY, &s).await {
                    tracing::warn!("sumit: saving state failed: {e:#}");
                    continue;
                }
            }
            Err(e) => {
                tracing::warn!("sumit: reading state failed: {e:#}");
                continue;
            }
        }
        poll_and_notify(db.as_ref(), &api, &cfg).await.ok();
        // Imported receipts are ordinary transactions waiting for Paamonim: send them now,
        // not at the next edit someone happens to make.
        crate::api::mirror_in_background(&db);
    }
}

/// One poll plus the push to devices when something new arrived. The error (if any) is also
/// kept in the state for the app to show.
pub async fn poll_and_notify(
    db: &dyn Storage,
    api: &dyn SumitApi,
    cfg: &Config,
) -> Result<PollSummary> {
    let last_notice = || async {
        load::<Vec<Notice>>(db, NOTICES_KEY)
            .await
            .unwrap_or_default()
            .iter()
            .map(|n| n.id)
            .max()
            .unwrap_or(0)
    };
    let before = last_notice().await;
    match crate::oplog::as_sync(poll_once(db, api, cfg, Utc::now())).await {
        Ok(s) => {
            tracing::info!(
                "sumit: {} new receipts, {} refunds, {} payment requests, {} transactions, {} calls",
                s.new_receipts,
                s.refunds,
                s.payment_requests,
                s.transactions,
                s.calls
            );
            if s.new_receipts > 0 || s.held > 0 || s.refunds > 0 {
                let news: Vec<Notice> = load::<Vec<Notice>>(db, NOTICES_KEY)
                    .await
                    .unwrap_or_default()
                    .into_iter()
                    .filter(|n| n.id > before)
                    .collect();
                crate::push::notify_all(db, &push_message(&news)).await;
            }
            Ok(s)
        }
        Err(e) => {
            tracing::warn!("sumit poll failed: {e:#}");
            Err(e)
        }
    }
}

/// Quota-guarded refresh of the account's Sumit income items (products), cached in `STATE_KEY`.
pub async fn refresh_products(
    db: &dyn Storage,
    api: &dyn SumitApi,
    cfg: &Config,
    now: DateTime<Utc>,
) -> Result<usize> {
    spend_call(db, cfg.monthly_limit, now).await?;
    let names = api.products().await?;
    let count = names.len();
    let mut state: State = load(db, STATE_KEY).await?;
    state.products.extend(names);
    save(db, STATE_KEY, &state).await?;
    Ok(count)
}

const MAX_CUSTOMER_PAGES: usize = 5;

/// Quota-guarded refresh of the account's Sumit customers list, cached in `CUSTOMERS_KEY` so CRM
/// can link existing customers without creating duplicates (typically 1 API call for up to 1,000
/// customers).
pub async fn refresh_customers(
    db: &dyn Storage,
    api: &dyn SumitApi,
    cfg: &Config,
    now: DateTime<Utc>,
) -> Result<CustomerCache> {
    let mut by_id: BTreeMap<i64, SumitCustomer> = BTreeMap::new();
    for page in 0..MAX_CUSTOMER_PAGES {
        spend_call(db, cfg.monthly_limit, now).await?;
        let batch = api.customers(page).await?;
        for c in batch.customers {
            by_id.insert(c.id, c);
        }
        if !batch.has_next {
            break;
        }
    }
    let mut customers: Vec<SumitCustomer> = by_id.into_values().collect();
    customers.sort_by(|a, b| a.name.cmp(&b.name).then(a.id.cmp(&b.id)));
    let cache = CustomerCache {
        updated_at: Some(now.to_rfc3339()),
        customers,
    };
    save(db, CUSTOMERS_KEY, &cache).await?;
    Ok(cache)
}

async fn upsert_cached_customer(db: &dyn Storage, incoming: SumitCustomer) -> Result<()> {
    let mut cache: CustomerCache = load(db, CUSTOMERS_KEY).await?;
    if let Some(existing) = cache.customers.iter_mut().find(|c| c.id == incoming.id) {
        if !incoming.name.is_empty() {
            existing.name = incoming.name;
        }
        if existing.email.is_none() {
            existing.email = incoming.email;
        }
        if existing.phone.is_none() {
            existing.phone = incoming.phone;
        }
        if existing.company_number.is_none() {
            existing.company_number = incoming.company_number;
        }
    } else {
        cache.customers.push(incoming);
        cache
            .customers
            .sort_by(|a, b| a.name.cmp(&b.name).then(a.id.cmp(&b.id)));
    }
    save(db, CUSTOMERS_KEY, &cache).await
}

/// Issue a new Sumit document (payment request or receipt) through the shared quota-guarded
/// gateway. For non-draft receipts, imports directly into budget-tracking transactions using the
/// already-known line items (saving a `getdetails` API call during the next poll) and marks the
/// cached record `crm_sent = true` so CRM doesn't receive a redundant echo.
pub async fn create_document_and_record(
    db: &dyn Storage,
    api: &dyn SumitApi,
    cfg: &Config,
    input: CreateDocumentInput,
    now: DateTime<Utc>,
) -> Result<CreateDocumentResult> {
    crate::oplog::as_sync(create_document_and_record_inner(db, api, cfg, input, now)).await
}

async fn create_document_and_record_inner(
    db: &dyn Storage,
    api: &dyn SumitApi,
    cfg: &Config,
    input: CreateDocumentInput,
    now: DateTime<Utc>,
) -> Result<CreateDocumentResult> {
    if !input.payload.is_object() {
        bail!("payload must be a JSON object");
    }
    if !matches!(input.doc_type, 1 | 2 | PAYMENT_REQUEST_TYPE) {
        bail!("unsupported Sumit document type: {}", input.doc_type);
    }
    if !(input.total_shekels.is_finite() && input.total_shekels > 0.0) {
        bail!("total_shekels must be a positive number");
    }
    let parsed_date = NaiveDate::parse_from_str(input.date.trim(), "%Y-%m-%d")
        .context("date must be YYYY-MM-DD")?;

    spend_call(db, cfg.monthly_limit, now).await?;
    let created = api.create_document(input.payload).await?;

    if let Some(cid) = created.customer_id {
        let name = input.customer.trim().to_string();
        if !name.is_empty() {
            let _ = upsert_cached_customer(
                db,
                SumitCustomer {
                    id: cid,
                    name,
                    email: input.customer_email.clone(),
                    phone: input.customer_phone.clone(),
                    company_number: None,
                },
            )
            .await;
        }
    }

    let mut budget_imported = false;
    let mut budget_held = false;
    let mut tx_ids: Vec<i64> = Vec::new();

    if !input.is_draft {
        let mut state: State = load(db, STATE_KEY).await?;
        let prev_last_date = state.last_date.clone();
        let mut recs: Vec<ReceiptRecord> = load(db, RECEIPTS_KEY).await?;
        let mut notices: Vec<Notice> = load(db, NOTICES_KEY).await?;

        let doc = DocSummary {
            id: created.doc_id,
            number: created.doc_number,
            date: parsed_date,
            customer: input.customer.trim().to_string(),
            total: input.total_shekels,
            doc_type: input.doc_type,
        };
        let details = DocDetails {
            items: input.items.clone(),
            customer_phone: input.customer_phone.clone(),
            customer_email: input.customer_email.clone(),
            description: input.description.clone(),
        };

        if is_payment_request(&doc) {
            for item in &details.items {
                if !item.name.is_empty() {
                    state.products.insert(item.name.clone());
                }
            }
            if !state.seen.contains(&doc.id) {
                state.seen.push(doc.id);
            }
            let mut rec = build_receipt_record(&doc, &details, Vec::new(), |_| None);
            rec.crm_sent = true;
            upsert_receipt_record(&mut recs, rec);
        } else {
            let settled =
                settle_doc(db, &mut state, doc, details, now, &mut recs, &mut notices).await?;
            match settled {
                Some(_) => {
                    budget_imported = true;
                    if let Some(rec) = recs.iter_mut().find(|r| r.doc_id == created.doc_id) {
                        tx_ids = rec.tx_ids.clone();
                        rec.crm_sent = true;
                    }
                }
                None => {
                    budget_held = true;
                    if let Some(rec) = recs.iter_mut().find(|r| r.doc_id == created.doc_id) {
                        rec.crm_sent = true;
                    }
                }
            }
            // Do not advance `last_date` or `watermark` past potentially unseen manual Sumit docs;
            // `state.seen` / `state.held` already prevents the next poll from re-fetching this doc.
            if prev_last_date.is_some() {
                state.last_date = prev_last_date;
            }
        }

        state.seen.sort_unstable();
        state.seen.dedup();
        if state.seen.len() > MAX_SEEN {
            let cut = state.seen.len() - MAX_SEEN;
            state.seen.drain(..cut);
        }
        if recs.len() > MAX_RECEIPTS {
            let mut excess = recs.len() - MAX_RECEIPTS;
            recs.retain(|r| {
                if excess > 0 && r.crm_sent {
                    excess -= 1;
                    false
                } else {
                    true
                }
            });
        }
        if notices.len() > MAX_NOTICES {
            let cut = notices.len() - MAX_NOTICES;
            notices.drain(..cut);
        }
        save(db, RECEIPTS_KEY, &recs).await?;
        save(db, NOTICES_KEY, &notices).await?;
        save(db, STATE_KEY, &state).await?;
    }

    let calls_this_month = calls_this_month(db, now).await?;
    Ok(CreateDocumentResult {
        doc_id: created.doc_id,
        doc_number: created.doc_number,
        customer_id: created.customer_id,
        document_download_url: created.document_download_url,
        document_payment_url: created.document_payment_url,
        calls_this_month,
        monthly_limit: cfg.monthly_limit,
        budget_imported,
        budget_held,
        tx_ids,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    #[test]
    fn slots_follow_israel_time() {
        // 2026-11-04 is winter time (UTC+2): 07:00 local = 05:00 UTC.
        let h = [7, 13, 19];
        let at = |s: &str| s.parse::<DateTime<Utc>>().unwrap();
        assert_eq!(
            next_slot(at("2026-11-04T03:00:00Z"), &h),
            at("2026-11-04T05:00:00Z")
        );
        assert_eq!(
            next_slot(at("2026-11-04T05:00:00Z"), &h),
            at("2026-11-04T11:00:00Z")
        );
        assert_eq!(
            next_slot(at("2026-11-04T17:30:00Z"), &h),
            at("2026-11-05T05:00:00Z")
        );
        // Summer time (UTC+3): 07:00 local = 04:00 UTC.
        assert_eq!(
            next_slot(at("2026-07-01T01:00:00Z"), &h),
            at("2026-07-01T04:00:00Z")
        );
        assert_eq!(slot_key(at("2026-11-04T11:00:00Z")), "2026-11-04T13");
    }

    #[test]
    fn hours_are_validated() {
        assert_eq!(parse_hours("19, 7,13").unwrap(), vec![7, 13, 19]);
        assert!(parse_hours("7,23").is_err());
        assert!(parse_hours("x").is_err());
    }

    #[test]
    fn totals_split_over_businesses() {
        let n = None;
        let s = split_total(11_800, &[(Some(1), 50.0), (Some(2), 30.0), (n, 20.0)], n);
        assert_eq!(s, vec![(Some(1), 5_900), (Some(2), 3_540), (n, 2_360)]);
        assert_eq!(s.iter().map(|x| x.1).sum::<i64>(), 11_800);
        assert_eq!(split_total(1_000, &[(n, 5.0)], n), vec![(n, 1_000)]);
        assert_eq!(split_total(1_000, &[], n), vec![(n, 1_000)]);
        assert_eq!(split_total(100, &[(Some(3), 0.0)], n), vec![(Some(3), 100)]);
        let odd = split_total(1_000, &[(Some(1), 1.0), (Some(2), 1.0), (n, 1.0)], n);
        assert_eq!(odd.iter().map(|x| x.1).sum::<i64>(), 1_000);
    }

    #[test]
    fn parses_list_and_details() {
        let v = json!({"Status": 0, "Data": {"HasNextPage": true, "Documents": [
            {"DocumentID": 7, "DocumentNumber": 1001, "Date": "2026-11-03T00:00:00+02:00",
             "CustomerName": " דנה ", "DocumentValue": 118.0, "CompanyValue": 118.0, "Type": 2},
            {"DocumentID": 8, "Date": "bad", "DocumentValue": 1.0, "Type": 2}]}});
        check_status(&v).unwrap();
        let p = parse_list(&v);
        assert!(p.has_next);
        assert_eq!(p.docs.len(), 1);
        assert_eq!(p.docs[0].customer, "דנה");
        assert_eq!(
            p.docs[0].date,
            NaiveDate::from_ymd_opt(2026, 11, 3).unwrap()
        );
        let d = json!({"Data": {"Items": [
            {"Quantity": 2, "UnitPrice": 40.0, "TotalPrice": 80.0, "Item": {"Name": "שמלה"}},
            {"Quantity": 1, "UnitPrice": 10.0, "Description": "משלוח"}]}});
        let items = parse_items(&d);
        assert_eq!(
            items[0],
            DocItem {
                name: "שמלה".into(),
                quantity: 2.0,
                total: 80.0
            }
        );
        assert_eq!(items[1].name, "משלוח");
        assert_eq!(items[1].total, 10.0);
        assert!(check_status(&json!({"Status": 1, "UserErrorMessage": "bad key"})).is_err());
    }

    /// A state past its baseline, so polls import.
    async fn armed(db: &dyn Storage) {
        let st = State {
            watermark: Some(0),
            ..State::default()
        };
        save(db, STATE_KEY, &st).await.unwrap();
    }

    fn cfg() -> Config {
        Config {
            base_url: String::new(),
            company_id: 1,
            api_key: "SECRET".into(),
            monthly_limit: 5,
            hours: vec![7, 13, 19],
        }
    }

    #[test]
    fn config_hides_the_key() {
        assert!(!format!("{:?}", cfg()).contains("SECRET"));
    }

    struct Fake {
        docs: Vec<DocSummary>,
        lists: Mutex<u32>,
        details: Mutex<u32>,
    }

    #[async_trait]
    impl SumitApi for Fake {
        async fn list(&self, _: NaiveDate, _: NaiveDate, _: usize) -> Result<ListPage> {
            *self.lists.lock().unwrap() += 1;
            Ok(ListPage {
                docs: self.docs.clone(),
                has_next: false,
            })
        }
        async fn items(&self, _: i64) -> Result<Vec<DocItem>> {
            *self.details.lock().unwrap() += 1;
            Ok(vec![
                DocItem {
                    name: "שמלה".into(),
                    quantity: 1.0,
                    total: 80.0,
                },
                DocItem {
                    name: "משלוח".into(),
                    quantity: 1.0,
                    total: 20.0,
                },
            ])
        }
        async fn products(&self) -> Result<Vec<String>> {
            Ok(vec!["שמלה".into(), "משלוח".into(), "צבע".into()])
        }
    }

    fn rule(business_id: Option<i64>, category_id: Option<i64>) -> ProductRule {
        ProductRule {
            business_id,
            category_id,
        }
    }

    #[tokio::test]
    async fn imports_once_splits_by_business_and_counts_calls() {
        let db = crate::testdb::fresh().await;
        let biz = db.insert_business("שמלות", false).await.unwrap();
        armed(&db).await;
        let cat = db.insert_category("הכנסות", true, None).await.unwrap();
        save(
            &db,
            PRODUCTS_KEY,
            &BTreeMap::from([
                (product_key("שמלה"), rule(Some(biz), Some(cat))),
                (product_key("משלוח"), rule(None, Some(cat))),
            ]),
        )
        .await
        .unwrap();
        let now: DateTime<Utc> = "2026-11-04T11:00:00Z".parse().unwrap();
        let doc = DocSummary {
            id: 77,
            number: Some(1001),
            date: NaiveDate::from_ymd_opt(2026, 11, 4).unwrap(),
            customer: "דנה".into(),
            total: 118.0,
            doc_type: 2,
        };
        let api = Fake {
            docs: vec![doc],
            lists: Mutex::new(0),
            details: Mutex::new(0),
        };
        let s = poll_once(&db, &api, &cfg(), now).await.unwrap();
        assert_eq!((s.new_receipts, s.transactions, s.calls), (1, 2, 2));
        let txs = db.list_transactions().await.unwrap();
        assert_eq!(txs.len(), 2);
        assert_eq!(txs.iter().map(|t| t.amount_agorot).sum::<i64>(), 11_800);
        assert!(txs.iter().all(|t| t.note.contains("[sumit:77]")));
        // They wait for Paamonim like any new transaction (the poll then starts the mirror).
        assert_eq!(
            db.pending_mirrors().await.unwrap().len(),
            txs.len(),
            "imported receipts are queued for Paamonim"
        );
        assert_eq!(db.business_links().await.unwrap().transactions.len(), 1);
        let notices: Vec<Notice> = load(&db, NOTICES_KEY).await.unwrap();
        assert_eq!(notices.len(), 1);
        // The second poll sees the same receipt: one list call, no details, no new transaction.
        let s = poll_once(&db, &api, &cfg(), now).await.unwrap();
        assert_eq!((s.new_receipts, s.calls), (0, 1));
        assert_eq!(db.list_transactions().await.unwrap().len(), 2);
        assert_eq!(*api.details.lock().unwrap(), 1);
        assert_eq!(calls_this_month(&db, now).await.unwrap(), 3);
        // The budget is enforced: 5 calls in the month, 3 spent.
        poll_once(&db, &api, &cfg(), now).await.unwrap();
        poll_once(&db, &api, &cfg(), now).await.unwrap();
        let e = poll_once(&db, &api, &cfg(), now).await.unwrap_err();
        assert!(e.to_string().contains("limit"));
        assert_eq!(*api.lists.lock().unwrap(), 4);
    }

    #[tokio::test]
    async fn marker_prevents_duplicates_after_a_crash() {
        let db = crate::testdb::fresh().await;
        let doc = DocSummary {
            id: 5,
            number: None,
            date: NaiveDate::from_ymd_opt(2026, 11, 4).unwrap(),
            customer: String::new(),
            total: 10.0,
            doc_type: 2,
        };
        let cat = db.insert_category("הכנסות", true, None).await.unwrap();
        let items = [DocItem {
            name: "שמלה".into(),
            quantity: 1.0,
            total: 10.0,
        }];
        let map = BTreeMap::from([(product_key("שמלה"), rule(None, Some(cat)))]);
        let a = import_receipt(&db, &doc, &items, &map).await.unwrap();
        let b = import_receipt(&db, &doc, &items, &map).await.unwrap();
        assert_eq!(a.tx_ids, b.tx_ids);
        assert!(b.record.is_none());
        assert_eq!(db.list_transactions().await.unwrap().len(), 1);
    }

    #[test]
    fn old_product_maps_still_load() {
        let m: BTreeMap<String, ProductRule> =
            serde_json::from_str(r#"{"a": 3, "b": {"business_id": null, "category_id": 5}}"#)
                .unwrap();
        assert_eq!(
            m["a"],
            ProductRule {
                business_id: Some(3),
                category_id: None
            }
        );
        assert_eq!(
            m["b"],
            ProductRule {
                business_id: None,
                category_id: Some(5)
            }
        );
    }

    #[tokio::test]
    async fn each_product_can_go_to_its_own_category() {
        let db = crate::testdb::fresh().await;
        let top = db.insert_category("הכנסות", true, None).await.unwrap();
        let sub = db
            .insert_category("תיקונים", true, Some(top))
            .await
            .unwrap();
        let plain = db.insert_category("אחר", true, None).await.unwrap();
        let doc = DocSummary {
            id: 6,
            number: Some(7),
            date: NaiveDate::from_ymd_opt(2026, 11, 4).unwrap(),
            customer: String::new(),
            total: 100.0,
            doc_type: 2,
        };
        let items = vec![
            DocItem {
                name: "שמלה".into(),
                quantity: 1.0,
                total: 75.0,
            },
            DocItem {
                name: "תיקון".into(),
                quantity: 1.0,
                total: 25.0,
            },
        ];
        let map = BTreeMap::from([
            (product_key("שמלה"), rule(None, Some(plain))),
            (product_key("תיקון"), rule(None, Some(sub))),
        ]);
        let r = import_receipt(&db, &doc, &items, &map).await.unwrap();
        assert_eq!(r.tx_ids.len(), 2);
        let mut txs = db.list_transactions().await.unwrap();
        txs.sort_by_key(|t| t.amount_agorot);
        assert_eq!(
            (txs[0].amount_agorot, txs[0].category_id),
            (2_500, Some(sub))
        );
        assert_eq!(
            (txs[1].amount_agorot, txs[1].category_id),
            (7_500, Some(plain))
        );
    }

    #[tokio::test]
    async fn a_receipt_without_a_usable_category_is_held_then_imported() {
        let db = crate::testdb::fresh().await;
        let top = db.insert_category("הכנסות", true, None).await.unwrap();
        let sub = db.insert_category("שמלות", true, Some(top)).await.unwrap();
        armed(&db).await;
        // A product pointing at a category that has sub-categories does not count.
        save(
            &db,
            PRODUCTS_KEY,
            &BTreeMap::from([(product_key("שמלה"), rule(None, Some(top)))]),
        )
        .await
        .unwrap();
        let now: DateTime<Utc> = "2026-11-04T11:00:00Z".parse().unwrap();
        let doc = DocSummary {
            id: 90,
            number: Some(5),
            date: NaiveDate::from_ymd_opt(2026, 11, 4).unwrap(),
            customer: "דנה".into(),
            total: 100.0,
            doc_type: 2,
        };
        let api = Fake {
            docs: vec![doc],
            lists: Mutex::new(0),
            details: Mutex::new(0),
        };
        let s = poll_once(&db, &api, &cfg(), now).await.unwrap();
        assert_eq!((s.new_receipts, s.transactions), (0, 0));
        assert!(db.list_transactions().await.unwrap().is_empty());
        let st: State = load(&db, STATE_KEY).await.unwrap();
        assert!(st.held.contains_key(&90) && st.seen.is_empty());
        let notices: Vec<Notice> = load(&db, NOTICES_KEY).await.unwrap();
        assert_eq!(notices.len(), 1);
        // The next poll does not fetch the held receipt's details again, nor notify again.
        poll_once(&db, &api, &cfg(), now).await.unwrap();
        assert_eq!(*api.details.lock().unwrap(), 1);
        assert_eq!(
            load::<Vec<Notice>>(&db, NOTICES_KEY).await.unwrap().len(),
            1
        );
        // Valid sub-categories for its products release it, without calling Sumit.
        save(
            &db,
            PRODUCTS_KEY,
            &BTreeMap::from([
                (product_key("שמלה"), rule(None, Some(sub))),
                (product_key("משלוח"), rule(None, Some(sub))),
            ]),
        )
        .await
        .unwrap();
        let lists = *api.lists.lock().unwrap();
        assert_eq!(retry_held(&db, now).await.unwrap(), 1);
        assert_eq!(*api.lists.lock().unwrap(), lists);
        let txs = db.list_transactions().await.unwrap();
        assert_eq!(txs.len(), 1);
        assert_eq!(txs[0].category_id, Some(sub));
        let st: State = load(&db, STATE_KEY).await.unwrap();
        assert!(st.held.is_empty() && st.seen == vec![90]);
        assert_eq!(retry_held(&db, now).await.unwrap(), 0);
    }

    #[tokio::test]
    async fn the_first_poll_only_records_a_baseline() {
        let db = crate::testdb::fresh().await;
        let now: DateTime<Utc> = "2026-11-04T11:00:00Z".parse().unwrap();
        let old = DocSummary {
            id: 10,
            number: Some(1),
            date: NaiveDate::from_ymd_opt(2026, 11, 1).unwrap(),
            customer: String::new(),
            total: 50.0,
            doc_type: 2,
        };
        let mut api = Fake {
            docs: vec![old.clone()],
            lists: Mutex::new(0),
            details: Mutex::new(0),
        };
        let s = poll_once(&db, &api, &cfg(), now).await.unwrap();
        assert!(s.baseline);
        // One call for the receipts, one for the product list; nothing imported.
        assert_eq!((s.new_receipts, s.calls), (0, 2));
        assert!(db.list_transactions().await.unwrap().is_empty());
        assert_eq!(*api.details.lock().unwrap(), 0);
        let st: State = load(&db, STATE_KEY).await.unwrap();
        assert!(st.products.contains("צבע") && st.products.contains("שמלה"));
        // Next poll: the old receipt stays ignored, a newer one is imported.
        let cat = db.insert_category("הכנסות", true, None).await.unwrap();
        save(
            &db,
            PRODUCTS_KEY,
            &BTreeMap::from([
                (product_key("שמלה"), rule(None, Some(cat))),
                (product_key("משלוח"), rule(None, Some(cat))),
            ]),
        )
        .await
        .unwrap();
        let newer = DocSummary {
            id: 11,
            number: Some(2),
            total: 20.0,
            ..old.clone()
        };
        api.docs = vec![old, newer];
        let s = poll_once(&db, &api, &cfg(), now).await.unwrap();
        assert!(!s.baseline);
        assert_eq!((s.new_receipts, s.transactions), (1, 1));
        let st: State = load(&db, STATE_KEY).await.unwrap();
        assert_eq!(st.watermark, Some(11));
    }

    #[tokio::test]
    async fn a_refund_is_a_negative_income_on_the_products_category() {
        let db = crate::testdb::fresh().await;
        let biz = db.insert_business("שמלות", false).await.unwrap();
        armed(&db).await;
        let cat = db.insert_category("הכנסות", true, None).await.unwrap();
        save(
            &db,
            PRODUCTS_KEY,
            &BTreeMap::from([
                (product_key("שמלה"), rule(Some(biz), Some(cat))),
                (product_key("משלוח"), rule(None, Some(cat))),
            ]),
        )
        .await
        .unwrap();
        let now: DateTime<Utc> = "2026-11-05T11:00:00Z".parse().unwrap();
        let doc = DocSummary {
            id: 90,
            number: Some(4000),
            date: NaiveDate::from_ymd_opt(2026, 11, 5).unwrap(),
            customer: "דנה".into(),
            total: -59.0,
            doc_type: 6,
        };
        let api = Fake {
            docs: vec![doc],
            lists: Mutex::new(0),
            details: Mutex::new(0),
        };
        let s = poll_once(&db, &api, &cfg(), now).await.unwrap();
        assert_eq!((s.refunds, s.new_receipts, s.transactions), (1, 0, 2));
        let txs = db.list_transactions().await.unwrap();
        assert_eq!(txs.len(), 2);
        // Negative, on the income category, split like a receipt, with the business tag kept.
        assert!(txs
            .iter()
            .all(|t| t.amount_agorot < 0 && t.category_id == Some(cat)));
        assert_eq!(txs.iter().map(|t| t.amount_agorot).sum::<i64>(), -5_900);
        assert!(txs
            .iter()
            .all(|t| t.note.starts_with("זיכוי 4000") && t.note.contains("[sumit:90]")));
        assert_eq!(db.business_links().await.unwrap().transactions.len(), 1);
        let n: Vec<Notice> = load(&db, NOTICES_KEY).await.unwrap();
        assert!(n[0].title.contains("זיכוי"));
    }

    #[tokio::test]
    async fn a_refund_of_an_unmapped_product_is_held_like_a_receipt() {
        let db = crate::testdb::fresh().await;
        armed(&db).await;
        let now: DateTime<Utc> = "2026-11-05T11:00:00Z".parse().unwrap();
        let doc = DocSummary {
            id: 91,
            number: Some(4001),
            date: NaiveDate::from_ymd_opt(2026, 11, 5).unwrap(),
            customer: String::new(),
            total: -50.0,
            doc_type: 6,
        };
        let api = Fake {
            docs: vec![doc],
            lists: Mutex::new(0),
            details: Mutex::new(0),
        };
        let s = poll_once(&db, &api, &cfg(), now).await.unwrap();
        assert_eq!((s.refunds, s.held), (0, 1));
        assert!(db.list_transactions().await.unwrap().is_empty());
        let n: Vec<Notice> = load(&db, NOTICES_KEY).await.unwrap();
        assert!(n[0].title.contains("זיכוי ממתין"));
        // Even while held for budget-category mapping, the receipt is cached for CRM forwarding.
        let recs: Vec<ReceiptRecord> = load(&db, RECEIPTS_KEY).await.unwrap();
        assert_eq!(recs.len(), 1);
        assert_eq!(recs[0].doc_id, 91);
        assert!(recs[0].is_credit);
        assert_eq!(recs[0].total_agorot, -5_000);
    }

    #[test]
    fn parses_full_details_and_legacy_receipt_records() {
        let v = json!({
            "Data": {
                "DocumentDescription": "שיעור פיתוח קול",
                "Customer": {
                    "Phone": "050-1234567",
                    "EmailAddress": "parent@example.com"
                },
                "Items": [
                    {"Quantity": 1, "UnitPrice": 180.0, "TotalPrice": 180.0, "Item": {"Name": "שיעור פיתוח קול"}}
                ]
            }
        });
        let details = parse_details(&v);
        assert_eq!(details.customer_phone.as_deref(), Some("050-1234567"));
        assert_eq!(
            details.customer_email.as_deref(),
            Some("parent@example.com")
        );
        assert_eq!(details.description.as_deref(), Some("שיעור פיתוח קול"));
        assert_eq!(details.items.len(), 1);

        // Legacy ReceiptRecord stored before crm_sent / contact fields existed still loads cleanly.
        let legacy = r#"{"doc_id":12,"number":100,"date":"2026-10-01","customer":"דנה","total_agorot":18000,"items":[],"tx_ids":[1],"sheet_sent":true}"#;
        let rec: ReceiptRecord = serde_json::from_str(legacy).unwrap();
        assert_eq!(rec.doc_id, 12);
        assert!(rec.crm_sent);
        assert!(!rec.is_credit);
    }

    #[tokio::test]
    async fn mid_batch_call_limit_still_persists_earlier_settled_receipts_for_crm() {
        let db = crate::testdb::fresh().await;
        armed(&db).await;
        let now: DateTime<Utc> = "2026-11-05T11:00:00Z".parse().unwrap();
        // 2 calls allowed: 1 for list + 1 for doc 92 details -> doc 93 hits monthly limit.
        let mut c = cfg();
        c.monthly_limit = 2;
        let api = Fake {
            docs: vec![
                DocSummary {
                    id: 92,
                    number: Some(4002),
                    date: NaiveDate::from_ymd_opt(2026, 11, 5).unwrap(),
                    customer: "מאיה".into(),
                    total: 200.0,
                    doc_type: 2,
                },
                DocSummary {
                    id: 93,
                    number: Some(4003),
                    date: NaiveDate::from_ymd_opt(2026, 11, 5).unwrap(),
                    customer: "נועה".into(),
                    total: 200.0,
                    doc_type: 2,
                },
            ],
            lists: Mutex::new(0),
            details: Mutex::new(0),
        };
        let err = poll_once(&db, &api, &c, now).await.unwrap_err();
        assert!(err.to_string().contains("monthly call limit"));

        // Doc 92 was settled before doc 93 hit the call limit and MUST still be cached for CRM.
        let recs: Vec<ReceiptRecord> = load(&db, RECEIPTS_KEY).await.unwrap();
        assert_eq!(recs.len(), 1);
        assert_eq!(recs[0].doc_id, 92);
        let state: State = load(&db, STATE_KEY).await.unwrap();
        assert_eq!(state.watermark, Some(92));
    }

    #[test]
    fn push_message_deep_links_to_sumit_page() {
        let msg = push_message(&[Notice {
            id: 1,
            at: "2026-11-05T17:00:00Z".into(),
            title: "התקבלה קבלה חדשה: ₪180.00".into(),
            body: "דנה · שיעור".into(),
            tx_ids: vec![1],
            read: false,
        }]);
        assert_eq!(msg.url, "/?action=sumit");
        assert_eq!(msg.tag, "sumit-receipt");
    }

    #[tokio::test]
    async fn payment_request_is_forwarded_to_crm_without_details_call_or_income_transaction() {
        let db = crate::testdb::fresh().await;
        armed(&db).await;
        let now: DateTime<Utc> = "2026-11-05T11:00:00Z".parse().unwrap();
        let doc = DocSummary {
            id: 95,
            number: Some(5001),
            date: NaiveDate::from_ymd_opt(2026, 11, 5).unwrap(),
            customer: "מתנ״ס תל אביב".into(),
            total: 1500.0,
            doc_type: PAYMENT_REQUEST_TYPE,
        };
        let api = Fake {
            docs: vec![doc],
            lists: Mutex::new(0),
            details: Mutex::new(0),
        };
        let s = poll_once(&db, &api, &cfg(), now).await.unwrap();
        // Only the single `documents/list` call is spent; 0 `getdetails` calls!
        assert_eq!(
            (
                s.payment_requests,
                s.new_receipts,
                s.refunds,
                s.transactions,
                s.calls
            ),
            (1, 0, 0, 0, 1)
        );
        assert_eq!(*api.details.lock().unwrap(), 0);
        // Never creates budget income transactions, held receipts, or budget-tracking notices.
        assert!(db.list_transactions().await.unwrap().is_empty());
        let notices: Vec<Notice> = load(&db, NOTICES_KEY).await.unwrap();
        assert!(notices.is_empty());
        // Cached in `sumit_receipts` for CRM forwarding with customer, date, amount, and doc_type 13.
        let recs: Vec<ReceiptRecord> = load(&db, RECEIPTS_KEY).await.unwrap();
        assert_eq!(recs.len(), 1);
        assert_eq!(recs[0].doc_id, 95);
        assert_eq!(recs[0].number, Some(5001));
        assert_eq!(recs[0].date, "2026-11-05");
        assert_eq!(recs[0].customer, "מתנ״ס תל אביב");
        assert_eq!(recs[0].total_agorot, 150_000);
        assert_eq!(recs[0].doc_type, 13);
        assert!(!recs[0].is_credit);
        assert!(recs[0].items.is_empty());
        assert!(recs[0].tx_ids.is_empty());

        // Polling again skips the already-seen payment request.
        let s2 = poll_once(&db, &api, &cfg(), now).await.unwrap();
        assert_eq!((s2.payment_requests, s2.calls), (0, 1));
    }

    struct CreateFake {
        created: CreatedDocument,
        docs: Vec<DocSummary>,
        creates: Mutex<u32>,
        details: Mutex<u32>,
    }

    #[async_trait]
    impl SumitApi for CreateFake {
        async fn list(&self, _: NaiveDate, _: NaiveDate, _: usize) -> Result<ListPage> {
            Ok(ListPage {
                docs: self.docs.clone(),
                has_next: false,
            })
        }
        async fn items(&self, _: i64) -> Result<Vec<DocItem>> {
            *self.details.lock().unwrap() += 1;
            Ok(vec![])
        }
        async fn products(&self) -> Result<Vec<String>> {
            Ok(vec!["הופעה בגנים".into(), "שיעור פיתוח קול".into()])
        }
        async fn create_document(&self, _: Value) -> Result<CreatedDocument> {
            *self.creates.lock().unwrap() += 1;
            Ok(self.created.clone())
        }
    }

    #[test]
    fn parses_created_document_response() {
        let v = json!({
            "Status": 0,
            "Data": {
                "DocumentID": 2881107322_i64,
                "DocumentNumber": 40012_i64,
                "CustomerID": 2881106839_i64,
                "DocumentDownloadURL": "https://app.sumit.co.il/download/abc",
                "DocumentPaymentURL": null
            }
        });
        let doc = parse_created_document(&v).unwrap();
        assert_eq!(doc.doc_id, 2881107322);
        assert_eq!(doc.doc_number, Some(40012));
        assert_eq!(doc.customer_id, Some(2881106839));
        assert_eq!(
            doc.document_download_url.as_deref(),
            Some("https://app.sumit.co.il/download/abc")
        );
        assert!(doc.document_payment_url.is_none());
        assert!(parse_created_document(&json!({"Data": {}})).is_err());
    }

    #[tokio::test]
    async fn create_receipt_imports_immediately_and_poll_skips_it() {
        let db = crate::testdb::fresh().await;
        let biz = db.insert_business("הופעות", false).await.unwrap();
        let cat = db
            .insert_category("הכנסות מהופעות", true, None)
            .await
            .unwrap();
        armed(&db).await;
        save(
            &db,
            PRODUCTS_KEY,
            &BTreeMap::from([(product_key("הופעה בגנים"), rule(Some(biz), Some(cat)))]),
        )
        .await
        .unwrap();
        let now: DateTime<Utc> = "2026-11-10T10:00:00Z".parse().unwrap();
        let created_doc = DocSummary {
            id: 505,
            number: Some(40012),
            date: NaiveDate::from_ymd_opt(2026, 11, 10).unwrap(),
            customer: "גן אילן".into(),
            total: 600.0,
            doc_type: 1,
        };
        let api = CreateFake {
            created: CreatedDocument {
                doc_id: 505,
                doc_number: Some(40012),
                customer_id: Some(9001),
                document_download_url: Some("https://sumit.example/pdf/505".into()),
                document_payment_url: None,
            },
            docs: vec![created_doc],
            creates: Mutex::new(0),
            details: Mutex::new(0),
        };
        let res = create_document_and_record(
            &db,
            &api,
            &cfg(),
            CreateDocumentInput {
                payload: json!({"Details": {"Type": 1}}),
                doc_type: 1,
                date: "2026-11-10".into(),
                customer: "גן אילן".into(),
                customer_phone: Some("0546694755".into()),
                customer_email: Some("gan@example.com".into()),
                description: Some("הופעות אוקטובר".into()),
                is_draft: false,
                total_shekels: 600.0,
                items: vec![
                    DocItem {
                        name: "הופעה בגנים".into(),
                        quantity: 1.0,
                        total: 300.0,
                    },
                    DocItem {
                        name: "הופעה בגנים".into(),
                        quantity: 1.0,
                        total: 300.0,
                    },
                ],
            },
            now,
        )
        .await
        .unwrap();

        assert_eq!(res.doc_id, 505);
        assert_eq!(res.doc_number, Some(40012));
        assert_eq!(res.customer_id, Some(9001));
        assert_eq!(res.calls_this_month, 1);
        assert!(res.budget_imported);
        assert!(!res.budget_held);
        assert_eq!(res.tx_ids.len(), 1);
        assert_eq!(*api.creates.lock().unwrap(), 1);

        let txs = db.list_transactions().await.unwrap();
        assert_eq!(txs.len(), 1);
        assert_eq!(txs[0].amount_agorot, 60_000);
        assert_eq!(txs[0].category_id, Some(cat));
        assert!(txs[0].note.contains("[sumit:505]"));

        // Cached with crm_sent = true so evening poll will neither re-fetch nor echo to CRM.
        let recs: Vec<ReceiptRecord> = load(&db, RECEIPTS_KEY).await.unwrap();
        assert_eq!(recs.len(), 1);
        assert_eq!(recs[0].doc_id, 505);
        assert!(recs[0].crm_sent);

        // Watermark stays at 0 so unseen older manual docs aren't skipped; seen contains 505.
        let st: State = load(&db, STATE_KEY).await.unwrap();
        assert_eq!(st.watermark, Some(0));
        assert!(st.seen.contains(&505));

        // Polling later sees doc 505 in `list` and skips it with 0 `getdetails` calls.
        let poll = poll_once(&db, &api, &cfg(), now).await.unwrap();
        assert_eq!((poll.new_receipts, poll.transactions), (0, 0));
        assert_eq!(*api.details.lock().unwrap(), 0);
    }

    #[tokio::test]
    async fn create_payment_request_and_draft_do_not_create_income_and_respect_limit() {
        let db = crate::testdb::fresh().await;
        armed(&db).await;
        let now: DateTime<Utc> = "2026-11-10T10:00:00Z".parse().unwrap();
        let mut c = cfg();
        c.monthly_limit = 2;
        let api = CreateFake {
            created: CreatedDocument {
                doc_id: 601,
                doc_number: Some(1001),
                customer_id: Some(9002),
                document_download_url: Some("https://sumit.example/pdf/601".into()),
                document_payment_url: Some("https://sumit.example/pay/601".into()),
            },
            docs: vec![],
            creates: Mutex::new(0),
            details: Mutex::new(0),
        };

        // 1) Payment request: no budget tx, recorded as seen & crm_sent=true.
        let pr = create_document_and_record(
            &db,
            &api,
            &c,
            CreateDocumentInput {
                payload: json!({"Details": {"Type": 13}}),
                doc_type: PAYMENT_REQUEST_TYPE,
                date: "2026-11-10".into(),
                customer: "גן אילן".into(),
                customer_phone: None,
                customer_email: None,
                description: None,
                is_draft: false,
                total_shekels: 600.0,
                items: vec![DocItem {
                    name: "הופעה בגנים".into(),
                    quantity: 2.0,
                    total: 600.0,
                }],
            },
            now,
        )
        .await
        .unwrap();
        assert!(!pr.budget_imported);
        assert!(!pr.budget_held);
        assert!(pr.tx_ids.is_empty());
        assert_eq!(pr.calls_this_month, 1);
        assert!(db.list_transactions().await.unwrap().is_empty());
        let recs: Vec<ReceiptRecord> = load(&db, RECEIPTS_KEY).await.unwrap();
        assert_eq!(recs.len(), 1);
        assert!(recs[0].crm_sent);

        // 2) Draft receipt: spends a call, touches neither receipts cache nor budget transactions.
        let draft = create_document_and_record(
            &db,
            &api,
            &c,
            CreateDocumentInput {
                payload: json!({"Details": {"Type": 1, "IsDraft": true}}),
                doc_type: 1,
                date: "2026-11-10".into(),
                customer: "גן אילן".into(),
                customer_phone: None,
                customer_email: None,
                description: None,
                is_draft: true,
                total_shekels: 600.0,
                items: vec![],
            },
            now,
        )
        .await
        .unwrap();
        assert!(!draft.budget_imported);
        assert_eq!(draft.calls_this_month, 2);
        assert_eq!(
            load::<Vec<ReceiptRecord>>(&db, RECEIPTS_KEY)
                .await
                .unwrap()
                .len(),
            1
        );

        // 3) Third call hits monthly limit and does NOT call Sumit.
        let err = create_document_and_record(
            &db,
            &api,
            &c,
            CreateDocumentInput {
                payload: json!({"Details": {"Type": 1}}),
                doc_type: 1,
                date: "2026-11-10".into(),
                customer: "גן אילן".into(),
                customer_phone: None,
                customer_email: None,
                description: None,
                is_draft: false,
                total_shekels: 600.0,
                items: vec![],
            },
            now,
        )
        .await
        .unwrap_err();
        assert!(err.to_string().contains("monthly call limit"));
        assert_eq!(*api.creates.lock().unwrap(), 2);

        // Customer returned from document creation is automatically cached for CRM linking.
        let cached: CustomerCache = load(&db, CUSTOMERS_KEY).await.unwrap();
        assert_eq!(cached.customers.len(), 1);
        assert_eq!(cached.customers[0].id, 9002);
        assert_eq!(cached.customers[0].name, "גן אילן");
    }

    #[test]
    fn parse_customers_reads_fields_and_has_next() {
        let raw = json!({
            "Status": 0,
            "Data": {
                "HasNextPage": true,
                "Customers": [
                    {
                        "ID": 101,
                        "Name": " גן אילן רמת גן ",
                        "EmailAddress": "ilan@gan.co.il",
                        "Phone": "050-1234567",
                        "CompanyNumber": "515123456"
                    },
                    {
                        "ID": 102,
                        "Name": "",
                        "EmailAddress": "skip@me.co.il"
                    }
                ]
            }
        });
        let page = parse_customers(&raw);
        assert!(page.has_next);
        assert_eq!(page.customers.len(), 1);
        assert_eq!(page.customers[0].id, 101);
        assert_eq!(page.customers[0].name, "גן אילן רמת גן");
        assert_eq!(page.customers[0].email.as_deref(), Some("ilan@gan.co.il"));
        assert_eq!(page.customers[0].phone.as_deref(), Some("050-1234567"));
        assert_eq!(
            page.customers[0].company_number.as_deref(),
            Some("515123456")
        );
    }

    #[tokio::test]
    async fn refresh_customers_caches_and_counts_calls() {
        struct CustomersFake {
            pages: Vec<Vec<SumitCustomer>>,
        }
        #[async_trait]
        impl SumitApi for CustomersFake {
            async fn list(&self, _: NaiveDate, _: NaiveDate, _: usize) -> Result<ListPage> {
                Ok(ListPage {
                    docs: vec![],
                    has_next: false,
                })
            }
            async fn items(&self, _: i64) -> Result<Vec<DocItem>> {
                Ok(vec![])
            }
            async fn products(&self) -> Result<Vec<String>> {
                Ok(vec![])
            }
            async fn customers(&self, page: usize) -> Result<CustomerListPage> {
                let customers = self.pages.get(page).cloned().unwrap_or_default();
                Ok(CustomerListPage {
                    customers,
                    has_next: page + 1 < self.pages.len(),
                })
            }
        }

        let db = crate::testdb::fresh().await;
        let now: DateTime<Utc> = "2027-01-02T10:00:00Z".parse().unwrap();
        let api = CustomersFake {
            pages: vec![
                vec![SumitCustomer {
                    id: 20,
                    name: "מתנ״ס תל אביב".into(),
                    email: Some("m@ta.co.il".into()),
                    phone: None,
                    company_number: None,
                }],
                vec![SumitCustomer {
                    id: 10,
                    name: "גן אילן".into(),
                    email: None,
                    phone: Some("050-1112222".into()),
                    company_number: None,
                }],
            ],
        };
        let cache = refresh_customers(&db, &api, &cfg(), now).await.unwrap();
        assert_eq!(cache.customers.len(), 2);
        assert!(cache.updated_at.is_some());
        assert_eq!(cache.customers[0].id, 10);
        assert_eq!(cache.customers[1].id, 20);
        assert_eq!(calls_this_month(&db, now).await.unwrap(), 2);
    }

    #[test]
    fn list_request_uses_max_page_size() {
        let from = NaiveDate::from_ymd_opt(2026, 1, 2).unwrap();
        let to = NaiveDate::from_ymd_opt(2027, 1, 3).unwrap();
        let p0 = list_request_body(from, to, 0);
        assert_eq!(p0["DateFrom"], "2026-01-02T00:00:00");
        assert_eq!(p0["DateTo"], "2027-01-03T23:59:59");
        assert_eq!(p0["IncludeDrafts"], false);
        assert_eq!(p0["Paging"]["StartIndex"], 0);
        assert_eq!(p0["Paging"]["PageSize"], 1000);
        let p2 = list_request_body(from, to, 2);
        assert_eq!(p2["Paging"]["StartIndex"], 2000);
        assert_eq!(p2["Paging"]["PageSize"], 1000);
    }

    #[tokio::test]
    async fn poll_uses_year_lookback_and_imports_backdated_receipt() {
        struct RecordingApi {
            docs: Vec<DocSummary>,
            windows: Mutex<Vec<(NaiveDate, NaiveDate)>>,
        }
        #[async_trait]
        impl SumitApi for RecordingApi {
            async fn list(&self, from: NaiveDate, to: NaiveDate, _: usize) -> Result<ListPage> {
                self.windows.lock().unwrap().push((from, to));
                let docs = self
                    .docs
                    .iter()
                    .filter(|d| d.date >= from && d.date <= to)
                    .cloned()
                    .collect();
                Ok(ListPage {
                    docs,
                    has_next: false,
                })
            }
            async fn items(&self, _: i64) -> Result<Vec<DocItem>> {
                Ok(vec![DocItem {
                    name: "שיעור".into(),
                    quantity: 1.0,
                    total: 180.0,
                }])
            }
            async fn products(&self) -> Result<Vec<String>> {
                Ok(vec![])
            }
        }

        let db = crate::testdb::fresh().await;
        let cat = db.insert_category("הכנסות", true, None).await.unwrap();
        save(
            &db,
            PRODUCTS_KEY,
            &BTreeMap::from([(product_key("שיעור"), rule(None, Some(cat)))]),
        )
        .await
        .unwrap();
        save(
            &db,
            STATE_KEY,
            &State {
                watermark: Some(100),
                last_date: Some("2027-01-01".into()),
                ..State::default()
            },
        )
        .await
        .unwrap();
        let now: DateTime<Utc> = "2027-01-02T10:00:00Z".parse().unwrap();
        let api = RecordingApi {
            docs: vec![DocSummary {
                id: 101,
                number: Some(500),
                date: NaiveDate::from_ymd_opt(2026, 11, 1).unwrap(),
                customer: "לקוח".into(),
                total: 180.0,
                doc_type: 2,
            }],
            windows: Mutex::new(Vec::new()),
        };

        let s = poll_once(&db, &api, &cfg(), now).await.unwrap();
        assert_eq!(s.new_receipts, 1);
        assert_eq!(s.transactions, 1);
        assert_eq!(
            *api.windows.lock().unwrap(),
            vec![(
                NaiveDate::from_ymd_opt(2026, 1, 2).unwrap(),
                NaiveDate::from_ymd_opt(2027, 1, 3).unwrap(),
            )]
        );
        let txs = db.list_transactions().await.unwrap();
        assert_eq!(txs.len(), 1);
        assert_eq!(txs[0].date, "2026-11-01");
    }
}

use super::businesses::check_business;
use super::error::{internal, ApiError};
use super::Db;
use crate::push;
use crate::sumit::{self, Notice, State as SumitState};
use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::Json;
use chrono::Utc;
use serde::{Deserialize, Serialize};

#[derive(Serialize)]
pub(crate) struct Product {
    name: String,
    business_id: Option<i64>,
    category_id: Option<i64>,
}

#[derive(Serialize)]
pub(crate) struct HeldReceipt {
    id: i64,
    customer: String,
    total: f64,
    products: Vec<String>,
}

#[derive(Serialize)]
pub(crate) struct Overview {
    /// `SUMIT_API_KEY` and `SUMIT_COMPANY_ID` are set on the server.
    configured: bool,
    last_poll_at: Option<String>,
    last_error: Option<String>,
    next_poll_at: Option<String>,
    calls_this_month: u32,
    monthly_limit: u32,
    products: Vec<Product>,
    notices: Vec<Notice>,
    /// Receipts waiting for a product to be given an income sub-category: (number, customer, total).
    held: Vec<HeldReceipt>,
    /// VAPID public key for subscribing to web push; absent when push is not set up.
    push_public_key: Option<String>,
}

fn config() -> Result<Option<sumit::Config>, ApiError> {
    sumit::Config::from_env()
        .map_err(|e| ApiError::new(StatusCode::SERVICE_UNAVAILABLE, format!("{e:#}")))
}

pub(crate) async fn overview(State(db): State<Db>) -> Result<Json<Overview>, ApiError> {
    let cfg = sumit::Config::from_env().ok().flatten();
    let state: SumitState = sumit::load(db.as_ref(), sumit::STATE_KEY)
        .await
        .map_err(internal)?;
    let map = sumit::product_map(db.as_ref()).await.map_err(internal)?;
    let mut products: Vec<Product> = state
        .products
        .iter()
        .map(|n| {
            let r = map.get(&sumit::product_key(n)).copied().unwrap_or_default();
            Product {
                name: n.clone(),
                business_id: r.business_id,
                category_id: r.category_id,
            }
        })
        .collect();
    for (k, b) in &map {
        if !state.products.iter().any(|n| sumit::product_key(n) == *k) {
            products.push(Product {
                name: k.clone(),
                business_id: b.business_id,
                category_id: b.category_id,
            });
        }
    }
    products.sort_by(|a, b| a.name.cmp(&b.name));
    let state_held: Vec<HeldReceipt> = state
        .held
        .values()
        .map(|h| HeldReceipt {
            id: h.doc.id,
            customer: h.doc.customer.clone(),
            total: h.doc.total,
            products: h.need.iter().filter(|n| !n.is_empty()).cloned().collect(),
        })
        .collect();
    let now = Utc::now();
    let hours = cfg
        .as_ref()
        .map_or(vec![sumit::DEFAULT_HOUR], |c| c.hours.clone());
    let mut notices: Vec<Notice> = sumit::load(db.as_ref(), sumit::NOTICES_KEY)
        .await
        .map_err(internal)?;
    notices.reverse();
    Ok(Json(Overview {
        configured: cfg.is_some(),
        last_poll_at: state.last_poll_at,
        last_error: state.last_error,
        next_poll_at: cfg
            .as_ref()
            .map(|_| sumit::next_slot(now, &hours).to_rfc3339()),
        calls_this_month: sumit::calls_this_month(db.as_ref(), now)
            .await
            .map_err(internal)?,
        monthly_limit: cfg.as_ref().map_or(0, |c| c.monthly_limit),
        products,
        held: state_held,
        notices,
        push_public_key: push::public_key(),
    }))
}

#[derive(Deserialize)]
pub(crate) struct ProductChoice {
    name: String,
    business_id: Option<i64>,
    category_id: Option<i64>,
}

/// Say which business and income category a Sumit product belongs to (both null removes the mapping). Applies to
/// receipts imported from now on.
pub(crate) async fn set_product(
    State(db): State<Db>,
    Json(b): Json<ProductChoice>,
) -> Result<StatusCode, ApiError> {
    let name = b.name.trim();
    if name.is_empty() || name.len() > 200 {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "product name is required".into(),
        ));
    }
    check_business(&db, b.business_id).await?;
    let mut map = sumit::product_map(db.as_ref()).await.map_err(internal)?;
    if let Some(id) = b.category_id {
        let cats = db.list_categories().await.map_err(internal)?;
        if !sumit::is_usable_category(&cats, id) {
            return Err(ApiError::new(
                StatusCode::BAD_REQUEST,
                "choose an income category that has no sub-categories".into(),
            ));
        }
    }
    if b.business_id.is_none() && b.category_id.is_none() {
        map.remove(&sumit::product_key(name));
    } else {
        map.insert(
            sumit::product_key(name),
            sumit::ProductRule {
                business_id: b.business_id,
                category_id: b.category_id,
            },
        );
    }
    sumit::save(db.as_ref(), sumit::PRODUCTS_KEY, &map)
        .await
        .map_err(internal)?;
    let mut state: SumitState = sumit::load(db.as_ref(), sumit::STATE_KEY)
        .await
        .map_err(internal)?;
    if state.products.insert(name.to_string()) {
        sumit::save(db.as_ref(), sumit::STATE_KEY, &state)
            .await
            .map_err(internal)?;
    }
    let retried = sumit::retry_held(db.as_ref(), Utc::now()).await;
    // Held receipts that became importable are new transactions: send them to Paamonim now.
    super::trigger_mirror(&db);
    retried.map_err(internal)?;
    Ok(StatusCode::NO_CONTENT)
}

pub(crate) async fn mark_read(State(db): State<Db>) -> Result<StatusCode, ApiError> {
    let mut notices: Vec<Notice> = sumit::load(db.as_ref(), sumit::NOTICES_KEY)
        .await
        .map_err(internal)?;
    for n in &mut notices {
        n.read = true;
    }
    sumit::save(db.as_ref(), sumit::NOTICES_KEY, &notices)
        .await
        .map_err(internal)?;
    Ok(StatusCode::NO_CONTENT)
}

/// Poll now instead of waiting for the next slot. Spends API calls (counted against the monthly
/// limit, which refuses further calls once reached).
pub(crate) async fn poll_now(State(db): State<Db>) -> Result<Json<sumit::PollSummary>, ApiError> {
    let cfg = config()?
        .ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, "Sumit is not configured".into()))?;
    let api = sumit::HttpApi::new(cfg.clone());
    let polled = sumit::poll_and_notify(db.as_ref(), &api, &cfg).await;
    // What was imported (even before an error stopped the poll) goes to Paamonim now.
    super::trigger_mirror(&db);
    polled
        .map(Json)
        .map_err(|e| ApiError::new(StatusCode::BAD_GATEWAY, format!("{e:#}")))
}

#[derive(Deserialize)]
pub(crate) struct Subscription {
    endpoint: String,
    /// What the browser made for encrypting pushes to it (absent in the old app).
    keys: Option<push::Keys>,
}

pub(crate) async fn subscribe(
    State(db): State<Db>,
    Json(b): Json<Subscription>,
) -> Result<StatusCode, ApiError> {
    push::subscribe(db.as_ref(), &b.endpoint, b.keys)
        .await
        .map_err(|e| ApiError::new(StatusCode::BAD_REQUEST, format!("{e:#}")))?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Serialize)]
pub(crate) struct Registered {
    registered: bool,
}

/// Does the server already hold this device's push endpoint? Asked before offering to enable notifications.
pub(crate) async fn push_check(
    State(db): State<Db>,
    Json(b): Json<Subscription>,
) -> Result<Json<Registered>, ApiError> {
    let registered = push::is_registered(db.as_ref(), &b.endpoint)
        .await
        .map_err(internal)?;
    Ok(Json(Registered { registered }))
}

fn check_internal_access(headers: &HeaderMap) -> Result<(), ApiError> {
    if headers.contains_key("origin") {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "internal endpoint cannot be called from a browser origin".into(),
        ));
    }
    let expected = std::env::var("INTERNAL_SUMIT_SECRET")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    if let Some(secret) = expected {
        let provided = headers
            .get("x-internal-secret")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("");
        if provided != secret {
            return Err(ApiError::new(
                StatusCode::UNAUTHORIZED,
                "invalid internal secret".into(),
            ));
        }
    }
    Ok(())
}

#[derive(Deserialize)]
pub(crate) struct InternalReceiptsQuery {
    since_id: Option<i64>,
    limit: Option<usize>,
}

#[derive(Serialize)]
pub(crate) struct InternalReceiptsResponse {
    configured: bool,
    last_poll_at: Option<String>,
    calls_this_month: u32,
    monthly_limit: u32,
    receipts: Vec<sumit::ReceiptRecord>,
}

/// Read cached Sumit receipts directly from DB (0 Sumit API calls) for the CRM service.
pub(crate) async fn internal_receipts(
    State(db): State<Db>,
    headers: HeaderMap,
    Query(q): Query<InternalReceiptsQuery>,
) -> Result<Json<InternalReceiptsResponse>, ApiError> {
    check_internal_access(&headers)?;
    let cfg = sumit::Config::from_env().ok().flatten();
    let state: SumitState = sumit::load(db.as_ref(), sumit::STATE_KEY)
        .await
        .map_err(internal)?;
    let mut receipts: Vec<sumit::ReceiptRecord> = sumit::load(db.as_ref(), sumit::RECEIPTS_KEY)
        .await
        .map_err(internal)?;
    if let Some(since_id) = q.since_id {
        receipts.retain(|r| r.doc_id > since_id);
    }
    receipts.sort_by_key(|r| r.doc_id);
    let limit = q.limit.unwrap_or(200).clamp(1, 500);
    if receipts.len() > limit {
        let cut = receipts.len() - limit;
        receipts.drain(..cut);
    }
    let now = Utc::now();
    Ok(Json(InternalReceiptsResponse {
        configured: cfg.is_some(),
        last_poll_at: state.last_poll_at,
        calls_this_month: sumit::calls_this_month(db.as_ref(), now)
            .await
            .map_err(internal)?,
        monthly_limit: cfg.as_ref().map_or(0, |c| c.monthly_limit),
        receipts,
    }))
}

/// Trigger a quota-guarded Sumit poll on behalf of the CRM service (same single poller & budget).
pub(crate) async fn internal_poll(
    State(db): State<Db>,
    headers: HeaderMap,
) -> Result<Json<sumit::PollSummary>, ApiError> {
    check_internal_access(&headers)?;
    poll_now(State(db)).await
}

#[derive(Deserialize)]
pub(crate) struct InternalProductsQuery {
    #[serde(default)]
    refresh: bool,
}

#[derive(Serialize)]
pub(crate) struct InternalProductsResponse {
    configured: bool,
    calls_this_month: u32,
    monthly_limit: u32,
    products: Vec<Product>,
}

/// Return cached Sumit income items (products) for CRM product mapping (0 API calls unless `?refresh=true`).
pub(crate) async fn internal_products(
    State(db): State<Db>,
    headers: HeaderMap,
    Query(q): Query<InternalProductsQuery>,
) -> Result<Json<InternalProductsResponse>, ApiError> {
    check_internal_access(&headers)?;
    let cfg = sumit::Config::from_env().ok().flatten();
    let now = Utc::now();
    if q.refresh {
        let cfg_ref = cfg.as_ref().ok_or_else(|| {
            ApiError::new(StatusCode::BAD_REQUEST, "Sumit is not configured".into())
        })?;
        let api = sumit::HttpApi::new(cfg_ref.clone());
        sumit::refresh_products(db.as_ref(), &api, cfg_ref, now)
            .await
            .map_err(|e| {
                let msg = format!("{e:#}");
                let status = if msg.contains("monthly call limit") {
                    StatusCode::TOO_MANY_REQUESTS
                } else {
                    StatusCode::BAD_GATEWAY
                };
                ApiError::new(status, msg)
            })?;
    }
    let state: SumitState = sumit::load(db.as_ref(), sumit::STATE_KEY)
        .await
        .map_err(internal)?;
    let map = sumit::product_map(db.as_ref()).await.map_err(internal)?;
    let mut products: Vec<Product> = state
        .products
        .iter()
        .map(|n| {
            let r = map.get(&sumit::product_key(n)).copied().unwrap_or_default();
            Product {
                name: n.clone(),
                business_id: r.business_id,
                category_id: r.category_id,
            }
        })
        .collect();
    for (k, b) in &map {
        if !state.products.iter().any(|n| sumit::product_key(n) == *k) {
            products.push(Product {
                name: k.clone(),
                business_id: b.business_id,
                category_id: b.category_id,
            });
        }
    }
    products.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(Json(InternalProductsResponse {
        configured: cfg.is_some(),
        calls_this_month: sumit::calls_this_month(db.as_ref(), now)
            .await
            .map_err(internal)?,
        monthly_limit: cfg.as_ref().map_or(0, |c| c.monthly_limit),
        products,
    }))
}

#[derive(Serialize)]
pub(crate) struct InternalCustomersResponse {
    configured: bool,
    calls_this_month: u32,
    monthly_limit: u32,
    updated_at: Option<String>,
    customers: Vec<sumit::SumitCustomer>,
}

/// Return cached Sumit customers for CRM customer linking (0 API calls unless `?refresh=true`).
pub(crate) async fn internal_customers(
    State(db): State<Db>,
    headers: HeaderMap,
    Query(q): Query<InternalProductsQuery>,
) -> Result<Json<InternalCustomersResponse>, ApiError> {
    check_internal_access(&headers)?;
    let cfg = sumit::Config::from_env().ok().flatten();
    let now = Utc::now();
    let cache = if q.refresh {
        let cfg_ref = cfg.as_ref().ok_or_else(|| {
            ApiError::new(StatusCode::BAD_REQUEST, "Sumit is not configured".into())
        })?;
        let api = sumit::HttpApi::new(cfg_ref.clone());
        sumit::refresh_customers(db.as_ref(), &api, cfg_ref, now)
            .await
            .map_err(|e| {
                let msg = format!("{e:#}");
                let status = if msg.contains("monthly call limit") {
                    StatusCode::TOO_MANY_REQUESTS
                } else {
                    StatusCode::BAD_GATEWAY
                };
                ApiError::new(status, msg)
            })?
    } else {
        sumit::load(db.as_ref(), sumit::CUSTOMERS_KEY)
            .await
            .map_err(internal)?
    };
    Ok(Json(InternalCustomersResponse {
        configured: cfg.is_some(),
        calls_this_month: sumit::calls_this_month(db.as_ref(), now)
            .await
            .map_err(internal)?,
        monthly_limit: cfg.as_ref().map_or(0, |c| c.monthly_limit),
        updated_at: cache.updated_at,
        customers: cache.customers,
    }))
}

/// Issue a new Sumit document (payment request or receipt) on behalf of CRM through the shared
/// quota-guarded Sumit gateway, immediately importing receipts into budget-tracking & Paamonim.
pub(crate) async fn internal_create_document(
    State(db): State<Db>,
    headers: HeaderMap,
    Json(input): Json<sumit::CreateDocumentInput>,
) -> Result<Json<sumit::CreateDocumentResult>, ApiError> {
    check_internal_access(&headers)?;
    let cfg = config()?
        .ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, "Sumit is not configured".into()))?;
    let api = sumit::HttpApi::new(cfg.clone());
    let created = sumit::create_document_and_record(db.as_ref(), &api, &cfg, input, Utc::now())
        .await
        .map_err(|e| {
            let msg = format!("{e:#}");
            let status = if msg.contains("monthly call limit") {
                StatusCode::TOO_MANY_REQUESTS
            } else if msg.contains("must be") || msg.contains("unsupported Sumit document type") {
                StatusCode::BAD_REQUEST
            } else {
                StatusCode::BAD_GATEWAY
            };
            ApiError::new(status, msg)
        })?;
    if created.budget_imported {
        super::trigger_mirror(&db);
    }
    Ok(Json(created))
}

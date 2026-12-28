//! All configuration comes from environment variables (see `.env.example`).

use std::collections::BTreeMap;
use std::env;
use std::time::Duration;

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct PageConfig {
    /// Facebook Page ID. May be empty only in the legacy single-token setup without META_PAGE_ID.
    pub id: String,
    /// Optional human-readable label for the tab and notifications; fetched from Meta when omitted.
    pub name: Option<String>,
    pub access_token: String,
    /// Optional per-Page Conversions API dataset (Pixel) ID; falls back to `META_CAPI_DATASET_ID`.
    pub capi_dataset_id: Option<String>,
    /// Optional per-Page Conversions API access token; falls back to `META_CAPI_ACCESS_TOKEN`.
    pub capi_access_token: Option<String>,
    /// Optional per-Page CAPI test event code; falls back to `META_CAPI_TEST_EVENT_CODE`.
    pub capi_test_event_code: Option<String>,
    /// Optional per-Page CRM base URL override; falls back to `CRM_URL`.
    pub crm_url: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CapiCredentials {
    pub dataset_id: String,
    pub access_token: String,
    pub test_event_code: Option<String>,
    pub event_source: String,
}

#[derive(Clone, Debug)]
pub struct Config {
    pub bind_addr: String,
    /// JSON file holding leads and push subscriptions. Empty = in memory only.
    pub data_file: String,
    pub app_secret: String,
    pub verify_token: String,
    /// Configured Facebook Pages (in display order).
    pub pages: Vec<PageConfig>,
    pub graph_base: String,
    pub capi_dataset_id: Option<String>,
    pub capi_access_token: Option<String>,
    pub capi_test_event_code: Option<String>,
    pub capi_event_source: String,
    pub capi_delay: Duration,
    /// Optional CRM web app base URL (e.g. `https://crm.example.com`) for one-click "Add to CRM".
    pub crm_url: Option<String>,
    pub vapid_public_key: String,
    pub vapid_private_key: String,
    pub vapid_subject: String,
}

fn var(name: &str) -> String {
    env::var(name).unwrap_or_default()
}

fn opt_var(name: &str) -> Option<String> {
    env::var(name)
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

/// Validates and normalizes an `http://` or `https://` base URL (trimming trailing slashes).
pub fn parse_http_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let url = reqwest::Url::parse(trimmed).ok()?;
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() {
        return None;
    }
    Some(url.as_str().trim_end_matches('/').to_string())
}

fn var_or(name: &str, default: &str) -> String {
    match env::var(name) {
        Ok(v) if !v.is_empty() => v,
        _ => default.to_string(),
    }
}

/// Parses configured Pages from an iterator of `(key, value)` environment pairs.
///
/// Supports:
/// - Numbered pages: `META_PAGE_<N>_ID`, `META_PAGE_<N>_ACCESS_TOKEN`, optional `META_PAGE_<N>_NAME`,
///   and optional `META_PAGE_<N>_CAPI_{DATASET_ID,ACCESS_TOKEN,TEST_EVENT_CODE}`
///   (ordered numerically by `N`, e.g. `1`, `2`, ...).
/// - Legacy single page: `META_PAGE_ID`, `META_PAGE_ACCESS_TOKEN`, optional `META_PAGE_NAME`,
///   and optional `META_PAGE_CAPI_{DATASET_ID,ACCESS_TOKEN,TEST_EVENT_CODE}`.
///
/// If both legacy and numbered vars are present, the legacy page is placed first unless its id
/// already appears in the numbered list.
pub fn parse_pages<I, K, V>(vars: I) -> Vec<PageConfig>
where
    I: IntoIterator<Item = (K, V)>,
    K: AsRef<str>,
    V: AsRef<str>,
{
    let mut legacy_id = String::new();
    let mut legacy_token = String::new();
    let mut legacy_name: Option<String> = None;
    let mut legacy_capi_dataset_id: Option<String> = None;
    let mut legacy_capi_access_token: Option<String> = None;
    let mut legacy_capi_test_event_code: Option<String> = None;
    let mut legacy_crm_url: Option<String> = None;

    #[derive(Default)]
    struct RawPage {
        id: String,
        token: String,
        name: Option<String>,
        capi_dataset_id: Option<String>,
        capi_access_token: Option<String>,
        capi_test_event_code: Option<String>,
        crm_url: Option<String>,
    }
    let mut numbered: BTreeMap<usize, RawPage> = BTreeMap::new();

    for (k, v) in vars {
        let k = k.as_ref();
        let v = v.as_ref().trim();
        match k {
            "META_PAGE_ID" => legacy_id = v.to_string(),
            "META_PAGE_ACCESS_TOKEN" => legacy_token = v.to_string(),
            "META_PAGE_NAME" if !v.is_empty() => legacy_name = Some(v.to_string()),
            "META_PAGE_CAPI_DATASET_ID" if !v.is_empty() => {
                legacy_capi_dataset_id = Some(v.to_string());
            }
            "META_PAGE_CAPI_ACCESS_TOKEN" if !v.is_empty() => {
                legacy_capi_access_token = Some(v.to_string());
            }
            "META_PAGE_CAPI_TEST_EVENT_CODE" if !v.is_empty() => {
                legacy_capi_test_event_code = Some(v.to_string());
            }
            "META_PAGE_CRM_URL" => {
                legacy_crm_url = parse_http_url(v);
            }
            _ => {
                let Some(rest) = k.strip_prefix("META_PAGE_") else {
                    continue;
                };
                let Some((num_str, field)) = rest.split_once('_') else {
                    continue;
                };
                let Ok(idx) = num_str.parse::<usize>() else {
                    continue;
                };
                let entry = numbered.entry(idx).or_default();
                match field {
                    "ID" => entry.id = v.to_string(),
                    "ACCESS_TOKEN" => entry.token = v.to_string(),
                    "NAME" if !v.is_empty() => entry.name = Some(v.to_string()),
                    "CAPI_DATASET_ID" if !v.is_empty() => {
                        entry.capi_dataset_id = Some(v.to_string());
                    }
                    "CAPI_ACCESS_TOKEN" if !v.is_empty() => {
                        entry.capi_access_token = Some(v.to_string());
                    }
                    "CAPI_TEST_EVENT_CODE" if !v.is_empty() => {
                        entry.capi_test_event_code = Some(v.to_string());
                    }
                    "CRM_URL" => {
                        entry.crm_url = parse_http_url(v);
                    }
                    _ => {}
                }
            }
        }
    }

    let mut pages = Vec::new();
    let mut seen_ids = std::collections::HashSet::new();

    if !legacy_id.is_empty() || !legacy_token.is_empty() {
        if !legacy_id.is_empty() {
            seen_ids.insert(legacy_id.clone());
        }
        pages.push(PageConfig {
            id: legacy_id,
            name: legacy_name,
            access_token: legacy_token,
            capi_dataset_id: legacy_capi_dataset_id,
            capi_access_token: legacy_capi_access_token,
            capi_test_event_code: legacy_capi_test_event_code,
            crm_url: legacy_crm_url,
        });
    }

    for (_, raw) in numbered {
        if raw.id.is_empty() && raw.token.is_empty() {
            continue;
        }
        if !raw.id.is_empty() && !seen_ids.insert(raw.id.clone()) {
            continue;
        }
        pages.push(PageConfig {
            id: raw.id,
            name: raw.name,
            access_token: raw.token,
            capi_dataset_id: raw.capi_dataset_id,
            capi_access_token: raw.capi_access_token,
            capi_test_event_code: raw.capi_test_event_code,
            crm_url: raw.crm_url,
        });
    }

    pages
}

impl Config {
    pub fn from_env() -> Config {
        let graph_version = var_or("META_GRAPH_VERSION", "v21.0");
        let graph_root = var_or("META_GRAPH_BASE", "https://graph.facebook.com");
        let delay_secs = env::var("META_CAPI_DELAY_SECS")
            .ok()
            .and_then(|v| v.trim().parse::<u64>().ok())
            .unwrap_or(10);
        Config {
            bind_addr: var_or("BIND_ADDR", "0.0.0.0:3000"),
            data_file: var_or("DATA_FILE", "data/db.json"),
            app_secret: var("META_APP_SECRET"),
            verify_token: var("META_VERIFY_TOKEN"),
            pages: parse_pages(env::vars()),
            graph_base: format!("{}/{}", graph_root.trim_end_matches('/'), graph_version),
            capi_dataset_id: opt_var("META_CAPI_DATASET_ID"),
            capi_access_token: opt_var("META_CAPI_ACCESS_TOKEN"),
            capi_test_event_code: opt_var("META_CAPI_TEST_EVENT_CODE"),
            capi_event_source: var_or("META_CAPI_EVENT_SOURCE", "meta-leads"),
            capi_delay: Duration::from_secs(delay_secs),
            crm_url: opt_var("CRM_URL").and_then(|v| parse_http_url(&v)),
            vapid_public_key: var("VAPID_PUBLIC_KEY"),
            vapid_private_key: var("VAPID_PRIVATE_KEY"),
            vapid_subject: var_or("VAPID_SUBJECT", "mailto:admin@example.com"),
        }
    }

    /// Resolves the CRM base URL for a Page, falling back to global `CRM_URL`.
    pub fn crm_url_for_page(&self, page: Option<&PageConfig>) -> Option<String> {
        page.and_then(|p| p.crm_url.as_deref())
            .or(self.crm_url.as_deref())
            .and_then(parse_http_url)
    }

    /// Resolves Conversions API credentials for a Page, falling back to global `META_CAPI_*` vars.
    pub fn capi_for_page(&self, page: Option<&PageConfig>) -> Option<CapiCredentials> {
        let dataset_id = page
            .and_then(|p| p.capi_dataset_id.as_deref())
            .or(self.capi_dataset_id.as_deref())
            .map(str::trim)
            .filter(|s| !s.is_empty())?;
        let access_token = page
            .and_then(|p| p.capi_access_token.as_deref())
            .or(self.capi_access_token.as_deref())
            .map(str::trim)
            .filter(|s| !s.is_empty())?;
        let test_event_code = page
            .and_then(|p| p.capi_test_event_code.as_deref())
            .or(self.capi_test_event_code.as_deref())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        Some(CapiCredentials {
            dataset_id: dataset_id.to_string(),
            access_token: access_token.to_string(),
            test_event_code,
            event_source: self.capi_event_source.clone(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_legacy_single_page() {
        let pages = parse_pages([
            ("META_PAGE_ID", "111"),
            ("META_PAGE_ACCESS_TOKEN", "tok1"),
            ("META_PAGE_NAME", "Page One"),
        ]);
        assert_eq!(
            pages,
            vec![PageConfig {
                id: "111".into(),
                name: Some("Page One".into()),
                access_token: "tok1".into(),
                ..Default::default()
            }]
        );
    }

    #[test]
    fn parses_numbered_pages_in_numeric_order() {
        let pages = parse_pages([
            ("META_PAGE_10_ID", "1010"),
            ("META_PAGE_10_ACCESS_TOKEN", "tok10"),
            ("META_PAGE_2_ID", "222"),
            ("META_PAGE_2_NAME", "Second"),
            ("META_PAGE_2_ACCESS_TOKEN", "tok2"),
            ("META_PAGE_1_ID", "111"),
            ("META_PAGE_1_ACCESS_TOKEN", "tok1"),
        ]);
        assert_eq!(
            pages,
            vec![
                PageConfig {
                    id: "111".into(),
                    name: None,
                    access_token: "tok1".into(),
                    ..Default::default()
                },
                PageConfig {
                    id: "222".into(),
                    name: Some("Second".into()),
                    access_token: "tok2".into(),
                    ..Default::default()
                },
                PageConfig {
                    id: "1010".into(),
                    name: None,
                    access_token: "tok10".into(),
                    ..Default::default()
                },
            ]
        );
    }

    #[test]
    fn combines_legacy_and_numbered_without_duplicating_ids() {
        let pages = parse_pages([
            ("META_PAGE_ID", "111"),
            ("META_PAGE_ACCESS_TOKEN", "tok1"),
            ("META_PAGE_1_ID", "111"),
            ("META_PAGE_1_ACCESS_TOKEN", "tok1-dup"),
            ("META_PAGE_2_ID", "222"),
            ("META_PAGE_2_ACCESS_TOKEN", "tok2"),
        ]);
        assert_eq!(pages.len(), 2);
        assert_eq!(pages[0].id, "111");
        assert_eq!(pages[0].access_token, "tok1");
        assert_eq!(pages[1].id, "222");
    }

    #[test]
    fn parses_capi_per_page_and_global_fallback() {
        let pages = parse_pages([
            ("META_PAGE_1_ID", "111"),
            ("META_PAGE_1_ACCESS_TOKEN", "tok1"),
            ("META_PAGE_1_CAPI_DATASET_ID", "ds-1"),
            ("META_PAGE_1_CAPI_ACCESS_TOKEN", "capi-1"),
            ("META_PAGE_1_CAPI_TEST_EVENT_CODE", "TEST123"),
            ("META_PAGE_2_ID", "222"),
            ("META_PAGE_2_ACCESS_TOKEN", "tok2"),
        ]);
        let cfg = Config {
            bind_addr: String::new(),
            data_file: String::new(),
            app_secret: String::new(),
            verify_token: String::new(),
            pages,
            graph_base: String::new(),
            capi_dataset_id: Some("ds-global".into()),
            capi_access_token: Some("capi-global".into()),
            capi_test_event_code: None,
            capi_event_source: "meta-leads".into(),
            capi_delay: Duration::from_secs(10),
            crm_url: None,
            vapid_public_key: String::new(),
            vapid_private_key: String::new(),
            vapid_subject: String::new(),
        };
        assert_eq!(
            cfg.capi_for_page(Some(&cfg.pages[0])),
            Some(CapiCredentials {
                dataset_id: "ds-1".into(),
                access_token: "capi-1".into(),
                test_event_code: Some("TEST123".into()),
                event_source: "meta-leads".into(),
            })
        );
        assert_eq!(
            cfg.capi_for_page(Some(&cfg.pages[1])),
            Some(CapiCredentials {
                dataset_id: "ds-global".into(),
                access_token: "capi-global".into(),
                test_event_code: None,
                event_source: "meta-leads".into(),
            })
        );
    }

    #[test]
    fn validates_and_resolves_crm_url_per_page_and_global() {
        assert_eq!(
            parse_http_url(" https://crm.example.com/// "),
            Some("https://crm.example.com".into())
        );
        assert_eq!(
            parse_http_url("http://localhost:3000/"),
            Some("http://localhost:3000".into())
        );
        assert_eq!(parse_http_url("javascript:alert(1)"), None);
        assert_eq!(parse_http_url("crm.example.com"), None);
        assert_eq!(parse_http_url(""), None);

        let pages = parse_pages([
            ("META_PAGE_1_ID", "111"),
            ("META_PAGE_1_ACCESS_TOKEN", "tok1"),
            ("META_PAGE_1_CRM_URL", "https://crm-1.example.com/"),
            ("META_PAGE_2_ID", "222"),
            ("META_PAGE_2_ACCESS_TOKEN", "tok2"),
            ("META_PAGE_2_CRM_URL", "javascript:bad"),
        ]);
        let cfg = Config {
            bind_addr: String::new(),
            data_file: String::new(),
            app_secret: String::new(),
            verify_token: String::new(),
            pages,
            graph_base: String::new(),
            capi_dataset_id: None,
            capi_access_token: None,
            capi_test_event_code: None,
            capi_event_source: "meta-leads".into(),
            capi_delay: Duration::from_secs(10),
            crm_url: Some("https://crm-global.example.com".into()),
            vapid_public_key: String::new(),
            vapid_private_key: String::new(),
            vapid_subject: String::new(),
        };
        assert_eq!(
            cfg.crm_url_for_page(Some(&cfg.pages[0])),
            Some("https://crm-1.example.com".into())
        );
        assert_eq!(
            cfg.crm_url_for_page(Some(&cfg.pages[1])),
            Some("https://crm-global.example.com".into())
        );
        assert_eq!(
            cfg.crm_url_for_page(None),
            Some("https://crm-global.example.com".into())
        );
    }
}

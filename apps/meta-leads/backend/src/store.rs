//! Tiny JSON-file store. Writes are serialised and atomic (write + rename),
//! which is plenty for a single instance with a few thousand leads.
//! Swap this module for a real database if you run more than one instance.

use std::collections::{BTreeMap, HashSet};
use std::path::PathBuf;

use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use tokio::sync::Mutex;

pub const ALLOWED_STAGE_COLORS: &[&str] =
    &["blue", "amber", "green", "slate", "rose", "violet", "teal"];

const TOMBSTONE_RETENTION_DAYS: i64 = 120;

fn default_stage_color() -> String {
    "blue".to_string()
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct Stage {
    pub id: String,
    pub name: String,
    #[serde(default = "default_stage_color")]
    pub color: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

pub fn default_stages() -> Vec<Stage> {
    vec![
        Stage {
            id: "intake".into(),
            name: "Intake".into(),
            color: "blue".into(),
            description: Some("ליד חדש שהתקבל וטרם טופל".into()),
        },
        Stage {
            id: "qualified".into(),
            name: "Qualified".into(),
            color: "amber".into(),
            description: Some("ליד רלוונטי ומתאים להמשך טיפול".into()),
        },
        Stage {
            id: "converted".into(),
            name: "Converted".into(),
            color: "green".into(),
            description: Some("נסגרה עסקה והפך ללקוח".into()),
        },
        Stage {
            id: "lost".into(),
            name: "Lost".into(),
            color: "slate".into(),
            description: Some("ליד מתאים שלא נסגר לבסוף".into()),
        },
        Stage {
            id: "not_qualified".into(),
            name: "Not Qualified".into(),
            color: "rose".into(),
            description: Some("ליד לא רלוונטי או לא מתאים".into()),
        },
    ]
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum CapiSyncStatus {
    Pending,
    Sent,
    Failed,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct CapiSyncState {
    pub status: CapiSyncStatus,
    pub event_name: String,
    pub updated_at: DateTime<Utc>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct Field {
    pub name: String,
    pub label: String,
    pub value: String,
}

/// A custom disclaimer checkbox on the lead form.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Disclaimer {
    pub key: String,
    pub checked: bool,
}

/// How a lead reached us.
#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum LeadSource {
    #[default]
    Webhook,
    /// Import of existing leads from the page's forms.
    Sync,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Lead {
    pub id: String,
    pub created_time: DateTime<Utc>,
    pub title: String,
    #[serde(default)]
    pub fields: Vec<Field>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub form_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub form_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ad_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ad_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub adset_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub adset_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub campaign_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub campaign_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub platform: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub is_organic: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub partner_name: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub disclaimers: Vec<Disclaimer>,
    /// Set when the Graph API lookup failed and only webhook data is available.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fetch_error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stage_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stage_updated_at: Option<DateTime<Utc>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub capi_sync: Option<CapiSyncState>,
    pub source: LeadSource,
    pub received_at: DateTime<Utc>,
}

impl Lead {
    /// A lead built from webhook data alone, for when the Graph lookup fails.
    pub fn bare(id: String, created_time: DateTime<Utc>, source: LeadSource) -> Lead {
        Lead {
            id,
            created_time,
            title: crate::meta::FALLBACK_TITLE.to_string(),
            fields: Vec::new(),
            form_id: None,
            form_name: None,
            page_id: None,
            ad_id: None,
            ad_name: None,
            adset_id: None,
            adset_name: None,
            campaign_id: None,
            campaign_name: None,
            platform: None,
            is_organic: None,
            partner_name: None,
            disclaimers: Vec::new(),
            fetch_error: None,
            stage_id: None,
            stage_updated_at: None,
            capi_sync: None,
            source,
            received_at: Utc::now(),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Subscription {
    pub endpoint: String,
    pub p256dh: String,
    pub auth: String,
    #[serde(default)]
    pub user_agent: String,
    #[serde(default)]
    pub added_at: Option<DateTime<Utc>>,
}

#[derive(Default, Serialize, Deserialize)]
struct Data {
    #[serde(default)]
    leads: BTreeMap<String, Lead>,
    #[serde(default)]
    subscriptions: BTreeMap<String, Subscription>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    stages: Vec<Stage>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    deleted_leads: BTreeMap<String, DateTime<Utc>>,
}

pub struct Store {
    file: Option<PathBuf>,
    data: Mutex<Data>,
}

impl Store {
    pub async fn open(file: &str) -> anyhow::Result<Store> {
        let mut data: Data = if file.is_empty() {
            Data::default()
        } else {
            let path = PathBuf::from(file);
            match tokio::fs::read(&path).await {
                Ok(bytes) => serde_json::from_slice(&bytes)?,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Data::default(),
                Err(e) => return Err(e.into()),
            }
        };
        if data.stages.is_empty() {
            data.stages = default_stages();
        } else if data.stages.iter().all(|s| s.description.is_none()) {
            let defaults = default_stages();
            for stage in &mut data.stages {
                if let Some(def) = defaults.iter().find(|d| d.id == stage.id) {
                    stage.description = def.description.clone();
                }
            }
        }
        Ok(Store {
            file: if file.is_empty() {
                None
            } else {
                Some(PathBuf::from(file))
            },
            data: Mutex::new(data),
        })
    }

    async fn persist(&self, data: &Data) -> anyhow::Result<()> {
        let Some(path) = &self.file else {
            return Ok(());
        };
        if let Some(dir) = path.parent() {
            tokio::fs::create_dir_all(dir).await?;
        }
        let tmp = path.with_extension("json.tmp");
        tokio::fs::write(&tmp, serde_json::to_vec_pretty(data)?).await?;
        tokio::fs::rename(&tmp, path).await?;
        Ok(())
    }

    pub async fn list_stages(&self) -> Vec<Stage> {
        self.data.lock().await.stages.clone()
    }

    pub async fn default_stage_id(&self) -> String {
        self.data
            .lock()
            .await
            .stages
            .first()
            .map(|s| s.id.clone())
            .unwrap_or_else(|| "intake".to_string())
    }

    /// Replaces the configured stages and reassigns any leads whose stage was removed to the
    /// first remaining stage. Returns the number of leads reassigned.
    pub async fn set_stages(&self, stages: Vec<Stage>) -> anyhow::Result<usize> {
        anyhow::ensure!(!stages.is_empty(), "at least one stage is required");
        let mut d = self.data.lock().await;
        let fallback = stages[0].id.clone();
        let valid: HashSet<String> = stages.iter().map(|s| s.id.clone()).collect();
        d.stages = stages;
        let mut reassigned = 0;
        for lead in d.leads.values_mut() {
            if let Some(ref current) = lead.stage_id {
                if !valid.contains(current) {
                    lead.stage_id = Some(fallback.clone());
                    reassigned += 1;
                }
            }
        }
        self.persist(&d).await?;
        Ok(reassigned)
    }

    /// Newest first.
    pub async fn list_leads(&self) -> Vec<Lead> {
        let d = self.data.lock().await;
        let mut v: Vec<Lead> = d.leads.values().cloned().collect();
        v.sort_by_key(|l| std::cmp::Reverse(l.created_time));
        v
    }

    pub async fn get_lead(&self, id: &str) -> Option<Lead> {
        self.data.lock().await.leads.get(id).cloned()
    }

    pub async fn has_lead(&self, id: &str) -> bool {
        self.data.lock().await.leads.contains_key(id)
    }

    pub async fn is_deleted(&self, id: &str) -> bool {
        self.data.lock().await.deleted_leads.contains_key(id)
    }

    pub async fn save_lead(&self, lead: Lead) -> anyhow::Result<()> {
        let mut d = self.data.lock().await;
        d.leads.insert(lead.id.clone(), lead);
        self.persist(&d).await
    }

    pub async fn update_lead_stage(
        &self,
        id: &str,
        stage_id: String,
        updated_at: DateTime<Utc>,
        capi_sync: Option<CapiSyncState>,
    ) -> anyhow::Result<Option<Lead>> {
        let mut d = self.data.lock().await;
        let Some(lead) = d.leads.get_mut(id) else {
            return Ok(None);
        };
        lead.stage_id = Some(stage_id);
        lead.stage_updated_at = Some(updated_at);
        lead.capi_sync = capi_sync;
        let cloned = lead.clone();
        self.persist(&d).await?;
        Ok(Some(cloned))
    }

    /// Records a CAPI send result only if the lead is still in `expected_stage_id`, so a stale
    /// background task never overwrites a newer stage change.
    pub async fn set_lead_capi_sync_if_stage(
        &self,
        id: &str,
        expected_stage_id: &str,
        sync: CapiSyncState,
    ) -> anyhow::Result<bool> {
        let mut d = self.data.lock().await;
        let Some(lead) = d.leads.get_mut(id) else {
            return Ok(false);
        };
        if lead.stage_id.as_deref() != Some(expected_stage_id) {
            return Ok(false);
        }
        lead.capi_sync = Some(sync);
        self.persist(&d).await?;
        Ok(true)
    }

    pub async fn remove_lead(&self, id: &str) -> anyhow::Result<()> {
        let mut d = self.data.lock().await;
        if d.leads.remove(id).is_some() {
            self.persist(&d).await?;
        }
        Ok(())
    }

    /// Deletes a lead locally and records a tombstone so sync/webhook retries do not re-import it.
    pub async fn delete_lead(&self, id: &str, now: DateTime<Utc>) -> anyhow::Result<bool> {
        let mut d = self.data.lock().await;
        if d.leads.remove(id).is_none() {
            return Ok(false);
        }
        d.deleted_leads.insert(id.to_string(), now);
        let cutoff = now - Duration::days(TOMBSTONE_RETENTION_DAYS);
        d.deleted_leads.retain(|_, at| *at > cutoff);
        self.persist(&d).await?;
        Ok(true)
    }

    pub async fn list_subscriptions(&self) -> Vec<Subscription> {
        self.data
            .lock()
            .await
            .subscriptions
            .values()
            .cloned()
            .collect()
    }

    pub async fn get_subscription(&self, endpoint: &str) -> Option<Subscription> {
        self.data.lock().await.subscriptions.get(endpoint).cloned()
    }

    pub async fn has_subscription(&self, endpoint: &str) -> bool {
        self.data.lock().await.subscriptions.contains_key(endpoint)
    }

    pub async fn add_subscription(&self, mut sub: Subscription) -> anyhow::Result<()> {
        sub.added_at = Some(Utc::now());
        let mut d = self.data.lock().await;
        d.subscriptions.insert(sub.endpoint.clone(), sub);
        self.persist(&d).await
    }

    pub async fn remove_subscription(&self, endpoint: &str) -> anyhow::Result<()> {
        let mut d = self.data.lock().await;
        if d.subscriptions.remove(endpoint).is_some() {
            self.persist(&d).await?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn backfills_default_stage_descriptions_for_legacy_db_files() {
        let path = std::env::temp_dir().join(format!(
            "meta-leads-store-backfill-{}.json",
            std::process::id()
        ));
        let path_str = path.to_str().unwrap();
        let legacy = serde_json::json!({
            "leads": {},
            "subscriptions": {},
            "stages": [
                { "id": "intake", "name": "Intake", "color": "blue" },
                { "id": "qualified", "name": "Qualified", "color": "amber" },
                { "id": "custom", "name": "Custom", "color": "teal" }
            ]
        });
        tokio::fs::write(&path, serde_json::to_vec(&legacy).unwrap())
            .await
            .unwrap();

        let store = Store::open(path_str).await.unwrap();
        let stages = store.list_stages().await;
        let defaults = default_stages();
        assert_eq!(stages[0].description, defaults[0].description);
        assert_eq!(stages[1].description, defaults[1].description);
        assert_eq!(stages[2].description, None);

        // Save with one description cleared while another stays set: reopening preserves None.
        let updated = vec![
            Stage {
                id: "intake".into(),
                name: "Intake".into(),
                color: "blue".into(),
                description: None,
            },
            Stage {
                id: "qualified".into(),
                name: "Qualified".into(),
                color: "amber".into(),
                description: Some("מותאם אישית".into()),
            },
        ];
        store.set_stages(updated).await.unwrap();

        let reopened = Store::open(path_str).await.unwrap();
        let reloaded = reopened.list_stages().await;
        assert_eq!(reloaded[0].description, None);
        assert_eq!(reloaded[1].description.as_deref(), Some("מותאם אישית"));

        let _ = tokio::fs::remove_file(&path).await;
    }
}

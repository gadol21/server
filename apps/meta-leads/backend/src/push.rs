//! Web Push fan-out to every subscribed device.

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde::Serialize;
use web_push_native::{
    jwt_simple::algorithms::{ECDSAP256KeyPairLike, ES256KeyPair},
    p256::PublicKey,
    Auth, WebPushBuilder,
};

use crate::store::{Store, Subscription};

#[derive(Serialize, Clone, Debug)]
pub struct Payload {
    pub title: String,
    pub body: String,
    pub url: String,
    #[serde(rename = "leadId", skip_serializing_if = "Option::is_none")]
    pub lead_id: Option<String>,
    pub tag: String,
}

#[derive(Debug, Default, PartialEq, Serialize)]
pub struct BroadcastResult {
    pub sent: usize,
    pub failed: usize,
}

pub struct Pusher {
    key: Option<ES256KeyPair>,
    pub public_key: String,
    subject: String,
    http: reqwest::Client,
}

/// Generates a VAPID key pair: (public, private), both base64url without padding.
pub fn generate_vapid() -> (String, String) {
    let key = ES256KeyPair::generate();
    let public = key.key_pair().public_key().to_bytes_uncompressed();
    (
        URL_SAFE_NO_PAD.encode(public),
        URL_SAFE_NO_PAD.encode(key.to_bytes()),
    )
}

impl Pusher {
    pub fn new(
        public_key: &str,
        private_key: &str,
        subject: &str,
        http: reqwest::Client,
    ) -> anyhow::Result<Pusher> {
        let key = if private_key.is_empty() || public_key.is_empty() {
            None
        } else {
            let bytes = URL_SAFE_NO_PAD
                .decode(private_key.trim_end_matches('='))
                .map_err(|e| anyhow::anyhow!("VAPID_PRIVATE_KEY is not base64url: {e}"))?;
            Some(
                ES256KeyPair::from_bytes(&bytes)
                    .map_err(|e| anyhow::anyhow!("VAPID_PRIVATE_KEY is invalid: {e}"))?,
            )
        };
        Ok(Pusher {
            key,
            public_key: public_key.to_string(),
            subject: subject.to_string(),
            http,
        })
    }

    pub fn enabled(&self) -> bool {
        self.key.is_some()
    }

    async fn send_one(
        &self,
        key: &ES256KeyPair,
        sub: &Subscription,
        body: &[u8],
    ) -> Result<(), SendError> {
        let p256dh = URL_SAFE_NO_PAD
            .decode(sub.p256dh.trim_end_matches('='))
            .map_err(|_| SendError::Bad("invalid p256dh base64url".into()))?;
        let auth = URL_SAFE_NO_PAD
            .decode(sub.auth.trim_end_matches('='))
            .map_err(|_| SendError::Bad("invalid auth base64url".into()))?;
        if auth.len() != 16 {
            return Err(SendError::Bad(format!(
                "invalid auth length {}",
                auth.len()
            )));
        }
        let builder = WebPushBuilder::new(
            sub.endpoint
                .parse()
                .map_err(|_| SendError::Bad("invalid endpoint URI".into()))?,
            PublicKey::from_sec1_bytes(&p256dh)
                .map_err(|_| SendError::Bad("invalid p256dh public key".into()))?,
            Auth::clone_from_slice(&auth),
        )
        .with_valid_duration(std::time::Duration::from_secs(24 * 3600))
        .with_vapid(key, &self.subject);
        let req = builder
            .build(body.to_vec())
            .map_err(|e| SendError::Bad(format!("could not build push request: {e}")))?;

        let mut r = self
            .http
            .post(req.uri().to_string())
            .header("Urgency", "high");
        for (name, value) in req.headers() {
            r = r.header(name, value);
        }
        let res = r
            .body(req.into_body())
            .send()
            .await
            .map_err(|e| SendError::Network(e.to_string()))?;
        let status = res.status().as_u16();
        if (200..=299).contains(&status) {
            return Ok(());
        }
        let detail = snippet(&res.text().await.unwrap_or_default());
        match status {
            404 | 410 => Err(SendError::Gone { status, detail }),
            s if detail.is_empty() => Err(SendError::Network(format!("push service returned {s}"))),
            s => Err(SendError::Network(format!(
                "push service returned {s}: {detail}"
            ))),
        }
    }

    async fn handle_failure(&self, store: &Store, sub: &Subscription, err: &SendError) {
        let ep = short_endpoint(&sub.endpoint);
        match err {
            SendError::Gone { status, detail } => {
                let extra = if detail.is_empty() {
                    String::new()
                } else {
                    format!(": {detail}")
                };
                tracing::warn!(
                    "pruning expired push subscription {ep} (HTTP {status}{extra}, ua=\"{}\")",
                    sub.user_agent
                );
                let _ = store.remove_subscription(&sub.endpoint).await;
            }
            SendError::Bad(reason) => {
                tracing::warn!(
                    "pruning invalid push subscription {ep} ({reason}, ua=\"{}\")",
                    sub.user_agent
                );
                let _ = store.remove_subscription(&sub.endpoint).await;
            }
            SendError::Network(reason) => {
                tracing::warn!("push to {ep} failed ({reason}, ua=\"{}\")", sub.user_agent);
            }
        }
    }

    /// Sends one notification to a single subscription; prunes it if expired or invalid.
    pub async fn send_to_subscription(
        &self,
        store: &Store,
        sub: &Subscription,
        payload: &Payload,
    ) -> Result<(), SendError> {
        let Some(key) = &self.key else {
            return Err(SendError::Bad("VAPID keys are not configured".into()));
        };
        let body = serde_json::to_vec(payload).expect("payload serialises");
        let res = self.send_one(key, sub, &body).await;
        if let Err(ref e) = res {
            self.handle_failure(store, sub, e).await;
        }
        res
    }

    /// Sends one notification to every subscribed device; prunes dead ones.
    pub async fn broadcast(&self, store: &Store, payload: &Payload) -> BroadcastResult {
        let Some(key) = &self.key else {
            return BroadcastResult::default();
        };
        let body = serde_json::to_vec(payload).expect("payload serialises");
        let subs = store.list_subscriptions().await;
        let results =
            futures::future::join_all(subs.iter().map(|s| self.send_one(key, s, &body))).await;
        let mut out = BroadcastResult::default();
        for (sub, res) in subs.iter().zip(results) {
            match res {
                Ok(()) => out.sent += 1,
                Err(e) => {
                    out.failed += 1;
                    self.handle_failure(store, sub, &e).await;
                }
            }
        }
        out
    }
}

pub(crate) fn short_endpoint(endpoint: &str) -> String {
    let mut chars = endpoint.chars();
    let head: String = chars.by_ref().take(60).collect();
    if chars.next().is_some() {
        format!("{head}…")
    } else {
        head
    }
}

fn snippet(body: &str) -> String {
    let normalized = body.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut chars = normalized.chars();
    let head: String = chars.by_ref().take(200).collect();
    if chars.next().is_some() {
        format!("{head}…")
    } else {
        head
    }
}

#[derive(Debug)]
pub enum SendError {
    /// 404/410 from the push service: the subscription is gone.
    Gone {
        status: u16,
        detail: String,
    },
    /// Malformed subscription or VAPID setup.
    Bad(String),
    Network(String),
}

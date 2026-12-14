use std::collections::HashSet;
use std::net::TcpListener;
use std::time::{Duration, Instant};

pub fn find_free_port(preferred: u16, used: &HashSet<u16>) -> Result<u16, String> {
    if preferred > 0 && !used.contains(&preferred) {
        if let Ok(listener) = TcpListener::bind(("127.0.0.1", preferred)) {
            let port = listener.local_addr().map(|a| a.port()).unwrap_or(preferred);
            drop(listener);
            return Ok(port);
        }
    }
    for _ in 0..32 {
        let listener = TcpListener::bind(("127.0.0.1", 0))
            .map_err(|e| format!("Failed to allocate ephemeral port: {e}"))?;
        let port = listener
            .local_addr()
            .map_err(|e| format!("Failed to read bound port: {e}"))?
            .port();
        drop(listener);
        if !used.contains(&port) {
            return Ok(port);
        }
    }
    Err("Could not allocate a free localhost port.".into())
}

pub async fn is_http_reachable(url: &str, timeout_ms: u64) -> bool {
    let client = match reqwest::Client::builder()
        .timeout(Duration::from_millis(timeout_ms))
        .no_proxy()
        .build()
    {
        Ok(c) => c,
        Err(_) => return false,
    };
    match client.get(url).send().await {
        Ok(resp) => resp.status().as_u16() < 500,
        Err(_) => false,
    }
}

pub async fn wait_for_http<F>(
    url: &str,
    timeout_ms: u64,
    poll_ms: u64,
    mut abort_check: F,
) -> Result<(), String>
where
    F: FnMut() -> Option<String>,
{
    let deadline = Instant::now() + Duration::from_millis(timeout_ms);
    let client = reqwest::Client::builder()
        .timeout(Duration::from_millis(1500))
        .no_proxy()
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;

    loop {
        if let Some(reason) = abort_check() {
            return Err(reason);
        }
        if let Ok(resp) = client.get(url).send().await {
            if resp.status().as_u16() < 500 {
                return Ok(());
            }
        }
        if Instant::now() >= deadline {
            return Err(format!("Timed out waiting for {url} after {timeout_ms}ms"));
        }
        tokio::time::sleep(Duration::from_millis(poll_ms)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reuses_preferred_or_falls_back_when_occupied() {
        let used = HashSet::new();
        let p1 = find_free_port(0, &used).unwrap();
        assert!(p1 > 0);

        let occupied = TcpListener::bind(("127.0.0.1", p1)).unwrap();
        let p2 = find_free_port(p1, &used).unwrap();
        assert_ne!(p1, p2);
        drop(occupied);
    }
}

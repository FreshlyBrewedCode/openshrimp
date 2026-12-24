#include "microlink.h"
#ifdef CONFIG_ML_OTA_ROLLBACK
#error MicroLink cannot confirm ShrimpOS images
#endif
#if !defined(CONFIG_ML_DERP_VERIFY_CERT) || !defined(CONFIG_ML_PACKET_FILTER_ENFORCE)
#error Missing security checks
#endif
#ifdef CONFIG_ML_ENABLE_CONFIG_HTTPD
#error No HTTP UI
#endif
#include "microlink_internal.h"
#include "nvs.h"
#include "esp_timer.h"

// Disposable v2.3.0 bench. Never put the session or login URL on the console.
static microlink_t *ml;
static uint32_t hub;
static int64_t next_try;

int probe_start(uint32_t ip) {
    if (ml) return -1;
    nvs_stats_t stats;
    if (nvs_get_stats(NULL, &stats) != ESP_OK || stats.free_entries < 200) return -2;
    const microlink_config_t cfg = {.device_name="shrimp-test", .priority_peer_ip=ip};
    hub = ip;
    ml = microlink_init(&cfg);
    if (!ml) return -3;
    return microlink_start(ml);
}

int probe_rebind(void) { return ml ? microlink_rebind(ml) : -1; }

// Trigger only the handshake side of ml_tcp.c, without opening a second
// socket or waiting for the peer on the main task.
int probe_poll(char *url, size_t cap) {
    if (!ml) return -1;
    microlink_state_t state = microlink_get_state(ml);
    if (state == ML_STATE_NEEDS_LOGIN) {
        if (microlink_get_auth_url(ml, url, cap) == ESP_OK) return 1;
    }
    if (state == ML_STATE_CONNECTED) {
        if (ml_wg_mgr_peer_is_up(ml, hub)) return 2;
        int64_t now = esp_timer_get_time();
        if (now >= next_try) {
            next_try = now + 5000000;
            ml_wg_mgr_post_request(ml, ML_PEER_REQ_HANDSHAKE, hub);
        }
    }
    return 10 + (int)state;
}

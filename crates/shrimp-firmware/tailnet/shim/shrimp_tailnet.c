// The Tailscale client behind five calls that never block (src/tailnet.rs, ADR 0019). MicroLink's
// own start, rebind and stop wait up to 30 s, so each runs on a short-lived task, one at a time.
// All calls come from the main task.
#include <stdatomic.h>
#include <string.h>

#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "microlink.h"
#include "microlink_internal.h"

// A build that would open the device or skip a check must not link.
#if !defined(CONFIG_ML_DERP_VERIFY_CERT) || !defined(CONFIG_ML_PACKET_FILTER_ENFORCE)
#error "The tailnet needs its relays' certificates checked and its policy enforced"
#endif
#if defined(CONFIG_ML_ENABLE_CONFIG_HTTPD) || defined(CONFIG_ML_OTA_ROLLBACK) || \
    defined(CONFIG_ML_SUBNET_ROUTER) || defined(CONFIG_ML_ENABLE_CELLULAR)
#error "MicroLink's settings page, update confirmation, routing and modem must be off"
#endif

#define OP_STACK 8192
#define NUDGE_US (5 * 1000000)

// The licences' notices, which every copy of the image has to carry (tailnet/microlink.nix).
extern const char notices[] asm("_binary_LICENSES_txt_start");

// Keep in step with `Tunnel` in src/tailnet/policy.rs.
enum { TN_OFF, TN_BUSY, TN_CONNECTING, TN_LOGIN, TN_READY, TN_UP, TN_REFUSED, TN_WRONG_TAG, TN_FAILED, TN_STUCK };
enum { TN_START, TN_REBIND, TN_STOP };

// Written by the operation's task while `busy`, read by main only when it is not.
static atomic_bool busy;
static microlink_t *client;
static int idle_state = TN_OFF; // what to say without a client
static int op;
static uint32_t hub;
static int64_t nudged;

static void run(void *arg) {
    (void)arg;
    if (op == TN_START) {
        const microlink_config_t config = {
            .device_name = "openshrimp",
            .priority_peer_ip = hub,
        };
        client = microlink_init(&config);
        if (client && microlink_start(client) != ESP_OK) {
            esp_err_t stopped = microlink_stop(client);
            if (stopped == ESP_OK) microlink_destroy(client);
            client = NULL;
            idle_state = stopped == ESP_OK ? TN_FAILED : TN_STUCK;
        } else {
            idle_state = client ? TN_OFF : TN_FAILED;
        }
    } else if (op == TN_REBIND) {
        microlink_rebind(client);
    } else if (microlink_stop(client) == ESP_OK) {
        microlink_destroy(client);
        client = NULL;
        idle_state = TN_OFF;
    } else {
        // A task that does not end keeps its memory: only a restart helps.
        client = NULL;
        idle_state = TN_STUCK;
    }
    atomic_store(&busy, false);
    vTaskDelete(NULL);
}

static bool begin(int what) {
    if (atomic_load(&busy) || idle_state == TN_STUCK || (what == TN_START) != (client == NULL)) return false;
    op = what;
    atomic_store(&busy, true);
    if (xTaskCreate(run, "tailnet_op", OP_STACK, NULL, 5, NULL) == pdPASS) return true;
    atomic_store(&busy, false);
    return false;
}

// `hub_ip` in host byte order.
bool shrimp_tailnet_start(uint32_t hub_ip) {
    if (atomic_load(&busy)) return false;
    asm volatile("" : : "r"(notices)); // or the linker drops them
    hub = hub_ip;
    nudged = 0;
    return begin(TN_START);
}

bool shrimp_tailnet_rebind(void) { return begin(TN_REBIND); }

bool shrimp_tailnet_stop(void) { return begin(TN_STOP); }

// How it stands. `want`: the tunnel to the hub is wanted, so ask for it when it is down.
int shrimp_tailnet_poll(bool want) {
    if (atomic_load(&busy)) return TN_BUSY;
    if (!client) return idle_state;
    if (client->tag_state == ML_TAG_WRONG) return TN_WRONG_TAG;
    // The control plane may be away for a while: the tunnel holds without it.
    if (client->tag_state == ML_TAG_OK && ml_wg_mgr_peer_is_up(client, hub)) return TN_UP;
    switch (microlink_get_state(client)) {
    case ML_STATE_NEEDS_LOGIN:
        return TN_LOGIN;
    case ML_STATE_AUTH_FAILED:
        return TN_REFUSED;
    case ML_STATE_CONNECTED:
        if (client->tag_state != ML_TAG_OK) return TN_CONNECTING;
        break;
    default:
        return TN_CONNECTING;
    }
    int64_t now = esp_timer_get_time();
    if (want && (!nudged || now - nudged >= NUDGE_US)) {
        nudged = now;
        ml_wg_mgr_post_request(client, ML_PEER_REQ_HANDSHAKE, hub);
    }
    return TN_READY;
}

// The login page of a pending enrollment. It is a credential: never logged.
bool shrimp_tailnet_login_url(char *buf, size_t len) {
    return !atomic_load(&busy) && client && microlink_get_auth_url(client, buf, len) == ESP_OK;
}

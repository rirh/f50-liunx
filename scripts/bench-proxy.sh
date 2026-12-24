#!/bin/sh
# Reproducible benchmark & diagnostics report for the ZTE F50 OpenWrt proxy stack.
# Compatible with BusyBox /bin/sh. Run directly on the device or via:
#   ssh root@192.168.0.1 'sh -s' < scripts/bench-proxy.sh

set -eu

DNS_DOMAIN="${BENCH_DNS_DOMAIN:-example.com}"
UBUS_CALLS="${BENCH_UBUS_CALLS:-10}"

now_ms() {
    if t=$(date +%s%3N 2>/dev/null); then
        case "$t" in
            ''|*[!0-9]*) ;;
            *)
                if [ "${#t}" -ge 12 ]; then
                    printf '%s\n' "$t"
                    return 0
                fi
                ;;
        esac
    fi
    if [ -r /proc/uptime ] && command -v awk >/dev/null 2>&1; then
        awk '{ printf "%d\n", $1 * 1000 }' /proc/uptime
        return 0
    fi
    date +%s | awk '{ printf "%d\n", $1 * 1000 }'
}

read_val() {
    if [ -r "$1" ]; then
        tr '\n' ' ' < "$1" | sed 's/[[:space:]]*$//'
    else
        printf 'n/a'
    fi
}

section() {
    printf '\n=== %s ===\n' "$1"
}

find_proxy_pid() {
    if command -v pidof >/dev/null 2>&1; then
        p=$(pidof f50-proxy 2>/dev/null | awk '{print $1}' || true)
        if [ -n "$p" ]; then
            printf '%s\n' "$p"
            return 0
        fi
    fi
    for d in /proc/[0-9]*; do
        [ -r "$d/comm" ] || continue
        if [ "$(cat "$d/comm" 2>/dev/null || true)" = "f50-proxy" ]; then
            printf '%s\n' "${d#/proc/}"
            return 0
        fi
    done
    return 1
}

json_field() {
    # $1 = json string, $2 = jsonfilter expression
    if command -v jsonfilter >/dev/null 2>&1; then
        printf '%s' "$1" | jsonfilter -e "$2" 2>/dev/null || true
    fi
}

printf 'ZTE F50 Proxy Benchmark Report (%s)\n' "$(date '+%Y-%m-%d %H:%M:%S' 2>/dev/null || printf 'unknown-time')"

# 1. Kernel tuning state
section "Kernel Tuning"
printf '%-30s %s\n' "tcp_congestion_control:" "$(read_val /proc/sys/net/ipv4/tcp_congestion_control)"
printf '%-30s %s\n' "default_qdisc:" "$(read_val /proc/sys/net/core/default_qdisc)"
printf '%-30s %s\n' "rmem_max:" "$(read_val /proc/sys/net/core/rmem_max)"
printf '%-30s %s\n' "wmem_max:" "$(read_val /proc/sys/net/core/wmem_max)"
printf '%-30s %s\n' "tcp_fastopen:" "$(read_val /proc/sys/net/ipv4/tcp_fastopen)"
printf '%-30s %s\n' "tcp_slow_start_after_idle:" "$(read_val /proc/sys/net/ipv4/tcp_slow_start_after_idle)"
printf '%-30s %s\n' "nf_conntrack_acct:" "$(read_val /proc/sys/net/netfilter/nf_conntrack_acct)"

printf '\nRPS masks:\n'
for iface in sipa_eth0 br-lan wlan0 usb0; do
    if [ -d "/sys/class/net/$iface/queues" ]; then
        masks=""
        for q in /sys/class/net/"$iface"/queues/rx-*/rps_cpus; do
            [ -r "$q" ] || continue
            qname=$(basename "$(dirname "$q")")
            m=$(read_val "$q")
            if [ -n "$masks" ]; then
                masks="$masks, $qname=$m"
            else
                masks="$qname=$m"
            fi
        done
        printf '  %-12s %s\n' "$iface:" "${masks:-no-rx-queues}"
    else
        printf '  %-12s %s\n' "$iface:" "absent"
    fi
done

# 2. f50-proxy process stats
section "f50-proxy Process"
if PID=$(find_proxy_pid); then
    RSS=$(awk '/^VmRSS:/ { print $2, $3 }' "/proc/$PID/status" 2>/dev/null || printf 'n/a')
    THREADS=$(awk '/^Threads:/ { print $2 }' "/proc/$PID/status" 2>/dev/null || printf 'n/a')
    FDS=$(ls -1 "/proc/$PID/fd" 2>/dev/null | wc -l | awk '{print $1}')
    GOMEMLIMIT=$(tr '\0' '\n' < "/proc/$PID/environ" 2>/dev/null | awk -F= '$1=="GOMEMLIMIT"{print $2}' || true)
    GOGC=$(tr '\0' '\n' < "/proc/$PID/environ" 2>/dev/null | awk -F= '$1=="GOGC"{print $2}' || true)
    printf '%-20s %s\n' "PID:" "$PID"
    printf '%-20s %s\n' "VmRSS:" "${RSS:-n/a}"
    printf '%-20s %s\n' "Threads:" "${THREADS:-n/a}"
    printf '%-20s %s\n' "Open FDs:" "${FDS:-n/a}"
    printf '%-20s %s\n' "GOMEMLIMIT:" "${GOMEMLIMIT:-<unset>}"
    printf '%-20s %s\n' "GOGC:" "${GOGC:-<unset>}"
else
    printf 'f50-proxy is not running\n'
fi

# 3. ubus f50.proxy status summary
section "ubus f50.proxy status"
if command -v ubus >/dev/null 2>&1; then
    STATUS_JSON=$(ubus call f50.proxy status 2>/dev/null || true)
    if [ -n "$STATUS_JSON" ]; then
        if command -v jsonfilter >/dev/null 2>&1; then
            STATE=$(json_field "$STATUS_JSON" '@.state')
            [ -n "$STATE" ] || STATE=$(json_field "$STATUS_JSON" '@.phase')
            ROUTING=$(json_field "$STATUS_JSON" '@.routing')
            Q_DROPS=$(json_field "$STATUS_JSON" '@.gateway.queue_drops')
            B_DROPS=$(json_field "$STATUS_JSON" '@.gateway.budget_drops')
            F_DROPS=$(json_field "$STATUS_JSON" '@.gateway.flow_drops')
            Q_BLOCKS=$(json_field "$STATUS_JSON" '@.gateway.quic_blocks')
            printf '%-20s %s\n' "state:" "${STATE:-n/a}"
            printf '%-20s %s\n' "routing:" "${ROUTING:-n/a}"
            printf '%-20s %s\n' "queue_drops:" "${Q_DROPS:-n/a}"
            printf '%-20s %s\n' "budget_drops:" "${B_DROPS:-n/a}"
            printf '%-20s %s\n' "flow_drops:" "${F_DROPS:-n/a}"
            printf '%-20s %s\n' "quic_blocks:" "${Q_BLOCKS:-n/a}"
        else
            printf '%s\n' "$STATUS_JSON"
        fi
    else
        printf 'ubus call f50.proxy status failed\n'
    fi
else
    printf 'ubus not available\n'
fi

# 4. nftables fast-path sets
section "nftables (inet f50_proxy)"
if command -v nft >/dev/null 2>&1; then
    NFT_OUT=$(nft list table inet f50_proxy 2>/dev/null || true)
    if [ -n "$NFT_OUT" ]; then
        for setname in direct4 direct6; do
            if printf '%s\n' "$NFT_OUT" | grep -q "@$setname"; then
                printf '%-20s %s\n' "@$setname fast-path:" "present"
            else
                printf '%-20s %s\n' "@$setname fast-path:" "absent"
            fi
        done
    else
        printf 'table inet f50_proxy not loaded\n'
    fi
else
    printf 'nft not available\n'
fi

# 5. Optional DNS cold/warm latency check
section "DNS Latency ($DNS_DOMAIN)"
if command -v nslookup >/dev/null 2>&1; then
    t0=$(now_ms)
    nslookup "$DNS_DOMAIN" >/dev/null 2>&1 || true
    t1=$(now_ms)
    nslookup "$DNS_DOMAIN" >/dev/null 2>&1 || true
    t2=$(now_ms)
    printf '%-20s %d ms\n' "cold lookup:" "$((t1 - t0))"
    printf '%-20s %d ms\n' "warm lookup:" "$((t2 - t1))"
else
    printf 'nslookup not available (skipped)\n'
fi

# 6. ubus f50.proxy status call latency
section "ubus Status Latency ($UBUS_CALLS calls)"
if command -v ubus >/dev/null 2>&1; then
    i=0
    t_start=$(now_ms)
    while [ "$i" -lt "$UBUS_CALLS" ]; do
        ubus call f50.proxy status >/dev/null 2>&1 || true
        i=$((i + 1))
    done
    t_end=$(now_ms)
    total_ms=$((t_end - t_start))
    avg_ms=$(awk -v t="$total_ms" -v n="$UBUS_CALLS" 'BEGIN { if (n > 0) printf "%.2f", t / n; else print "0.00" }')
    printf '%-20s %d ms\n' "total ($UBUS_CALLS calls):" "$total_ms"
    printf '%-20s %s ms\n' "average:" "$avg_ms"
else
    printf 'ubus not available (skipped)\n'
fi

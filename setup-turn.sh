#!/bin/bash
# ═══════════════════════════════════════════
#  CRYPTO — coturn auto-setup
#  Запускать: sudo bash setup-turn.sh
# ═══════════════════════════════════════════
set -e

echo ""
echo "╔══════════════════════════════════════╗"
echo "║   CRYPTO TURN SERVER — УСТАНОВКА    ║"
echo "╚══════════════════════════════════════╝"
echo ""

# Определяем публичный IP
SERVER_IP=$(curl -s --max-time 5 ifconfig.me || curl -s --max-time 5 api.ipify.org || curl -s --max-time 5 ipinfo.io/ip)
if [ -z "$SERVER_IP" ]; then
  echo "Не могу определить IP. Введи вручную:"
  read -p "Публичный IP сервера: " SERVER_IP
fi

TURN_USER="crypto"
TURN_PASS="turn_$(cat /dev/urandom | tr -dc 'a-zA-Z0-9' | head -c 16)"

echo "► Обновляем систему..."
apt-get update -qq
apt-get install -y -qq coturn curl ufw

echo "► Включаем coturn как сервис..."
sed -i 's/#TURNSERVER_ENABLED=1/TURNSERVER_ENABLED=1/' /etc/default/coturn 2>/dev/null || true
grep -q "TURNSERVER_ENABLED=1" /etc/default/coturn || echo "TURNSERVER_ENABLED=1" >> /etc/default/coturn

echo "► Пишем конфиг..."
cat > /etc/turnserver.conf << EOF
# CRYPTO TURN SERVER
listening-port=3478
alt-listening-port=3479
listening-ip=0.0.0.0
relay-ip=${SERVER_IP}
external-ip=${SERVER_IP}

# Порты для relay (UDP)
min-port=49152
max-port=65535

# Аутентификация
lt-cred-mech
user=${TURN_USER}:${TURN_PASS}
realm=crypto.turn

# Производительность
total-quota=0
max-bps=0
no-multicast-peers
no-loopback-peers

# Логи
log-file=/var/log/turnserver.log
simple-log
EOF

echo "► Настраиваем файрвол..."
ufw --force enable
ufw allow ssh
ufw allow 3478/tcp
ufw allow 3478/udp
ufw allow 3479/udp
ufw allow 5349/tcp
ufw allow 5349/udp
ufw allow 49152:65535/udp

echo "► Запускаем coturn..."
systemctl restart coturn
systemctl enable coturn
sleep 2

STATUS=$(systemctl is-active coturn)

echo ""
echo "╔══════════════════════════════════════════════╗"
echo "║           УСТАНОВКА ЗАВЕРШЕНА!               ║"
echo "╠══════════════════════════════════════════════╣"
printf "║  IP:       %-34s║\n" "${SERVER_IP}"
printf "║  Port:     %-34s║\n" "3478"
printf "║  User:     %-34s║\n" "${TURN_USER}"
printf "║  Pass:     %-34s║\n" "${TURN_PASS}"
printf "║  Статус:   %-34s║\n" "${STATUS}"
echo "╚══════════════════════════════════════════════╝"
echo ""
echo "  ► Скопируй IP, User и Pass и отправь Claude!"
echo ""

# Shared settings. The device is reached over SSH as root (OpenWrt's dropbear).
PM ?= pnpm
DEVICE ?= root@192.168.0.1
STAGE_DEVICE ?= $(DEVICE)
SSH_OPTS ?= -o ConnectTimeout=8

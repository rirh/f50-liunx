<div align="center">

<img src="f50-web/public/favicon.svg" width="112" height="112" alt="F50 Linux">

# F50 Linux

**让中兴 ZTE F50 随身 5G 路由器运行 OpenWrt**

一个 Rust 守护进程 `f50d` 接管基带、移动数据、短信、Wi-Fi、USB 和系统，再配一个网页控制台。<br>
原厂 Android 保留在另一个槽位，随时可以切回去。

![OpenWrt 25.12](https://img.shields.io/badge/OpenWrt-25.12-00B5E2?logo=openwrt&logoColor=white)
![Rust](https://img.shields.io/badge/f50d-Rust-B7410E?logo=rust&logoColor=white)
![React](https://img.shields.io/badge/web-React%20%2B%20Vite-61DAFB?logo=react&logoColor=black)
![Go](https://img.shields.io/badge/proxy-Go%20%2B%20Xray-00ADD8?logo=go&logoColor=white)
![License: MIT](https://img.shields.io/badge/license-MIT-2dd4bf)

[功能](#功能) · [首次安装](#首次安装) · [系统切换](#在-android-和-openwrt-之间切换) · [日常开发](#日常开发) · [维护](#维护)

</div>

---

## 亮点

- **原生 OpenWrt**：完整的 OpenWrt 25.12，`apk` 装包、LuCI 协议、WireGuard、SQM 都能用
- **一个守护进程管全部**：`f50d` 以 ubus 对象 `f50.*` 提供基带、数据、短信、网络和系统功能，网页和命令行用的是同一套接口
- **双系统**：Android 和 OpenWrt 各占一个启动槽位，命令或按钮切换；Linux 默认连续五次启动失败后自动回到 Android
- **透明代理**：内置 Xray 引擎和分流规则，局域网设备和本机流量都能接管

## 功能

网页控制台默认在 `http://192.168.0.1/`，用 OpenWrt 的 root 账户登录。

| 分区         | 内容                                                                                                                                                                                 |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **仪表盘**   | 运营商、网络制式、实时网速、本期流量、信号、按设备自动统计的流量，以及 CPU、内存、存储和温度                                                                                         |
| **移动网络** | 信号与小区（服务小区、邻区、载波聚合）、移动数据与 APN、流量统计与限额、SIM 卡、网络锁定（锁频 / 锁小区）                                                                            |
| **短信**     | 收发与会话                                                                                                                                                                           |
| **连接**     | Wi-Fi 热点、Wi-Fi 上网（连接其他 Wi-Fi 作为上行）、局域网与 DHCP、USB 网络                                                                                                           |
| **代理**     | 订阅与节点（VLESS、Hysteria2、Trojan、VMess、Shadowsocks、SOCKS5、HTTP）、策略组与测速、分流（智能分流 / 全局代理 / 全部直连，自定义规则与应用分流）、连接与日志；可指定设备不走代理 |
| **系统**     | 系统信息、性能与温控、指示灯、系统设置、系统更新、启动                                                                                                                               |
| **工具**     | 命令行（浏览器里的 root shell，刷新页面不断开）、AT 终端、后台任务、系统日志                                                                                                         |

页面数据通过 `f50.live.topics` 实时推送（标题栏显示「实时」），旧固件可用 `f50.live`。推送不可用时自动改为定时刷新。

每设备流量由 `f50d` 自动统计并定期保存。统计需要经过防火墙的桥接钩子，因此固件会关闭可绕过这些钩子的软件转发加速。

## 快速开始

```sh
make backup     # 先备份不可替代的分区
make kernel     # 构建内核（只需一次）
make install    # 构建 f50d 和网页，开启 ADB，刷入 OpenWrt
```

装好后用 USB 连接电脑，打开 `http://192.168.0.1/`。详细步骤见下文。

## 目录

| 目录                                | 内容                                                                                                                                       |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| [`f50d/`](f50d/README.md)           | 设备守护进程（Rust），以 ubus 对象 `f50.*` 提供全部功能，接口见 [`f50d/docs/API.md`](f50d/docs/API.md)                                     |
| `f50-web/`                          | 网页控制台（React + Vite），经 uhttpd 的 `/ubus` 调用 `f50d`                                                                               |
| [`f50-proxy/`](f50-proxy/README.md) | 代理引擎：直接用 one-node 的客户端内核（`one-node/app/client`，Xray-core + 分流规则）构建，由 `f50d` 的 `f50.proxy` 管理，设计见 [`DESIGN.md`](f50-proxy/DESIGN.md) |
| `install.sh`、`installer/`、`boot/` | 从原厂 Android 首次安装：启动镜像、Linux 槽位、根文件系统                                                                                  |
| `uninstall.sh`                      | 卸载 Linux，恢复原厂 Android                                                                                                               |
| `android/magisk/`                   | Android 里切回 Linux 用的 Magisk 模块                                                                                                      |
| `systems/openwrt/`                  | OpenWrt 根文件系统（docker 构建，内含 f50d 和网页）                                                                                        |
| `kernel/`                           | 厂商 5.4 内核构建与主线移植基线，产物在 `out/`                                                                                             |
| `make/`                             | 全部 make 命令，`make` 查看说明                                                                                                            |

## 准备

在 macOS 或 Linux 上：

- `adb`（macOS：`brew install android-platform-tools`）、Python 3、`lz4`、docker
- Rust 稳定版（1.98+，`aarch64-unknown-linux-musl` 目标），构建 f50d
- Node.js + pnpm，构建网页
- Go 1.27+，构建代理引擎
- 一根能传数据的 USB 线

可选：复制 `make/local.mk.example` 为 `make/local.mk`，修改设备地址等设置。

## 首次安装

设备运行原厂固件时：

```sh
make backup     # 先备份不可替代的分区
make kernel     # 构建内核（只需一次）
make install    # 构建 f50d 和网页，开启 ADB，刷入 OpenWrt
```

`make install` 依次构建 f50d、代理引擎和网页，开启 ADB 并准备 root，再运行安装器；根文件系统直接使用这次构建的
f50d 和代理引擎，不再重复编译（单独运行 `./install.sh` 或 `systems/openwrt/build-rootfs.sh` 时由脚本自己构建）。
如果开启 ADB 失败，先在原厂管理页 `http://192.168.0.1` 用**管理密码**打开「ADB 调试」，或运行 `make adb`，再重试。

只想检查空间、不写入：`make install-check`。它是只读的：不开启 ADB、不准备 root、不改 USB 功能，所以需要设备已经
通过 USB ADB 连接，已启动 Android 并有 root shell。缺少 root shell 时可先运行 `make adb-root`。
启动链和需要上传辅助程序的在线缩容能力会标记为未检查。

从设备拉取的厂商文件（Android 厂商子集、GPU 子集、Wi-Fi/蓝牙固件）缓存在 `work/`，并用 `work/vendor.key`
记下设备序列号和固件版本：换了设备或固件（含 OTA）会自动丢弃旧缓存重新拉取。安装时回答不要 GPU，则 GPU 子集
既不拉取、`cltest` 也不编译，镜像里也不打包。设置 `F50_REUSE_BUILD=1` 时，只在本地打包输入一致时复用此前用该选项生成的 rootfs。

全新安装后设备重启进入 OpenWrt，电脑通过 USB 网络连接，打开 `http://192.168.0.1/` 登录。
首次安装默认只授权安装电脑的 USB ADB 公钥。已有设备升级时保留用户明确设置的授权模式、密钥和启停状态。
升级会保留已配置的 LAN 地址，可在「网络 → 局域网」修改。用 `make ssh DEVICE_IP=192.168.77.1` 可以连接仍使用旧地址的设备。
原厂 Android 也使用 `192.168.0.1`。如果打开该地址仍进入 ZTE 原厂页面，请确认设备已启动 OpenWrt，并访问 OpenWrt 的实际 LAN 地址。

> [!IMPORTANT]
> 刷机前务必先运行 `make backup`。备份里有设备独有的分区，丢了无法从别处找回。

### Linux 7.3.6 独立移植

`make kernel-mainline` 直接下载 kernel.org 的 Linux 源码，校验固定的 SHA-256，并用 arm64 Docker 构建 `Image`、UMS9620 参考板 DTB 和 `.config`。产物在 `out/mainline/7.3.6/`，供板级调试使用。安装和正式 OTA 当前使用厂商 5.4。

板级移植从 F50 的启动镜像、设备树和 5.4 厂商源码入手。先验证 LK 能传入正确的 F50 设备树和保留内存布局，并看到串口和 initramfs 日志。接着适配存储和 USB，最后验证基带 SIPC/SIPA 及 PCIe Wi-Fi。通过真机启动和 Android 回退演练后，再接回安装器。

## 在 Android 和 OpenWrt 之间切换

在这台电脑的项目目录中，通过 USB 数据线执行：

```sh
make android    # 返回 Android，并设为默认启动
make openwrt    # 自动准备 Android root，切回 OpenWrt，并恢复 OpenWrt 默认启动
```

Android 下运行 `make openwrt` 时，电脑还需连接 F50 的 Wi-Fi。命令复用本项目构建的 `work/busybox` 和切换脚本，
无需安装 Magisk；切换不会重新刷入镜像或同步 TrustOS。多台 USB 设备连接时用 `F50_SERIAL=...` 指定目标。

也可以不用电脑：

- **OpenWrt → Android**：侧边栏账户菜单里的「切换到 Android」，或在设备上执行
  `ubus call f50.boot android`（两秒后重启进入 Android）
- **Android → OpenWrt**：Magisk → 模块 → F50 Linux switch → 操作；或在电脑上
  `adb shell su -c f50-linux`（`su -c "f50-linux status"` 只查看两个槽位）

切换只写 misc 分区里的启动控制块。默认启动 Linux 时，连续五次启动未确认后会自动回到 Android，安装时可以设置为 1–6 次。
启动确认要求 `f50.system status` 成功、管理 LAN 有地址和已就绪的网口，以及该地址能打开管理网页。Wi-Fi 和 USB 网络共用此 LAN，检查无需客户端已接入。SIM 和运营商注册状态可以在移动网络页面单独查看。

如果本地管理面在启动检查期限内未就绪，`ubus call f50.boot get` 的启动报告会记录原因，下一次启动继续使用原来的试启动计数。

看设备当前在哪个系统：`adb devices -l`，序列号以 `F50LINUX-` 开头是 OpenWrt，纯数字是 Android。

## 日常开发

```sh
make dev            # 网页开发服务器 127.0.0.1:5173，/ubus 转发到设备
make test           # f50d 和代理引擎的测试，网页 lint 和类型检查
make deploy         # 通过 SSH 部署 f50d、代理引擎和网页到运行中的设备
make deploy-f50d    # 只换 f50d 并重启守护进程
make deploy-web     # 只部署网页
make deploy-reboot  # 部署完成后再整机重启（make -j 下也保持先部署后重启）
make ssh            # 登录设备
make status         # 内核、版本、内存和 f50d 状态
make logs           # 跟踪系统日志
```

## 维护

```sh
make uninstall        # 卸载 Linux，恢复原厂 Android
make reset-password   # 在 Android 里重置 OpenWrt 的 root 密码
make collect-logs     # Linux 启动失败回到 Android 后，收集启动日志
make backup-full      # 全分区备份
```

## 发布和 OTA

在干净的发布提交上执行 `make release`。命令按 UTC 生成 `vYYYY.MM.DD.N` 标签并推送到 `origin`，GitHub Actions 随后构建、签名并上传固件。本地的 `make release` 返回表示标签已推送，构建和发布结果在 GitHub Actions 查看。

发布仓库需要配置 `ONE_NODE_TOKEN`，授予对 One Node App 和 Core 两个源码仓库的读取权限。`F50_RELEASE_KEY` 则是与镜像内 `release.pub` 配对的 usign 私钥。

OpenWrt 上运行 `f50-update check` 查看本项目的 GitHub Release，运行 `f50-update apply` 更新。原先没有内置 `f50-update` 的设备需要先做一次源码升级。已有设备信任的发布公钥需要与 OTA 签名匹配，换钥时可以通过可信源码升级安装新公钥。

## 许可

MIT，见 [LICENSE](LICENSE)。

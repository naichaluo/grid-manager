# 网格先锋 · Grid Manager

轻量级一线团队（代理商 / 渠道门店 / 直销队员）目标下发、每日填报、重点业务看板与排行榜管理系统。  
采用 **「Node.js (>=22.5) + 内置 `node:sqlite` + 液态毛玻璃双层 Web UI + 轻量安卓 WebView 壳」** 架构——业务更新只需部署服务端，团队手机端打开 App 自动生效，无需反复重装 APK。

---

## 核心特性

- **一级首页 + 二级功能架构（暗调鎏金液态毛玻璃风格）**
  - 一级首页展示当前登录人渠道/姓名、管理员上传的**当日主图/战报海报**（自适应不裁剪，支持全屏放大）与三大核心入口：**今日任务 / 排行榜 / 重点业务**。
  - 二级页面提供完整数据交互与顶部「返回首页」导航，兼容安卓物理返回键。
- **自定义周期目标 & Excel 一键批量导入**
  - 支持 **日目标 / 2日目标 / 3日目标 / 周目标 / 自定义起止日期**，支持一键复用上一周期目标。
  - 下载标准 `.xlsx` 模板，一张表同时完成**批量建号（店名/人名、手机号、代理商/直销队员、片区）**与**当日/周期任务分配**；同时支持网页在线矩阵微调。
- **每日新增完成值填报**
  - 成员每日填写当日新增完成数（支持 `−/+` 与 `+1/+3/+5/+10` 快捷加数），系统按日期留痕并自动累加周期进度与达成率。
- **重点业务看板 & 微信群催报**
  - 本地内置 Apache ECharts 可视化图表（目标 vs 累计完成 vs 今日新增；代理商 vs 直销队员分渠道达成率对比）。
  - 自动统计今日未填报人员，支持一键复制微信群催报话术，管理员可代填修正。
- **公开排行榜 & 双表 Excel 导出**
  - 支持按「周期累计 / 今日完成」「综合 / 单项重点业务」「全员 / 代理商 / 直销队员」多维度实时排名。
  - 后台一键导出双工作表精排版 `.xlsx`（`当日完成明细` + `周期累计进度汇总`）。

---

## 快速本地启动

需要 **Node.js >= 22.5**（使用内置 `node:sqlite`，零 C++ 原生编译依赖）：

```bash
npm install
npm run seed   # 写入演示数据与示例当日海报
npm start      # 访问 http://127.0.0.1:3100
```

演示账号（上线前请勿执行 `npm run seed`，直接通过环境变量指定你的管理员账号）：
- 管理员：`13800000000` / `admin123`
- 代理商示例：`13800001001` / `123456`
- 直销队员示例：`13800002001` / `123456`

运行自动化端到端测试（共 11 项）：
```bash
npm run test:smoke
```

---

## 生成安卓 APK（免应用商店审核）

[`android/`](./android) 为完整 Kotlin + WebView 安卓工程（支持 30 天免登录、下拉刷新、Excel 上传与导出下载、断网自定义服务器地址）。

### 方式一：GitHub Actions 云端自动构建（推荐，无需本机安装 Android Studio）
1. 在 GitHub 仓库进入 **Settings → Secrets and variables → Actions → Variables**，新建变量 `SERVER_URL`，值为你的线上 HTTPS 域名（如 `https://grid.example.com`）。
2. 进入 **Actions → Build Android APK → Run workflow**，约 2 分钟后即可在 Artifacts 下载 `grid-manager-apk`。
3. 将 APK 改名为 `grid-manager.apk` 放入服务器 `public/downloads/` 目录，成员即可在页面「我的 → 安卓 App 安装包」一键下载安装。

### 方式二：Android Studio 本地构建
打开 [`android/`](./android) 目录，修改 `app/build.gradle.kts` 中的 `DEFAULT_SERVER_URL` 后执行 `Build APK(s)`。

---

## 服务器部署（Ubuntu + Nginx + systemd）

参见 [`deploy/grid-manager.service`](./deploy/grid-manager.service) 与 [`deploy/nginx-grid.conf`](./deploy/nginx-grid.conf)：

```bash
# 1. 上传代码到 /opt/grid-manager 并安装生产依赖
npm install --omit=dev

# 2. 通过环境变量设置正式管理员账号（首次启动自动初始化，不含演示数据）
# DEFAULT_ADMIN_PHONE=你的手机号 DEFAULT_ADMIN_PASS=你的强密码 npm start

# 3. 安装 systemd 服务并配置 Nginx + Certbot HTTPS
```

> 数据安全提示：本项目适合存放内部团队管理台账与任务汇总数值，请勿在公网服务器上传客户敏感个人隐私信息。

## License

[MIT](./LICENSE)

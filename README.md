# 产品蓝图工作台（`dsh-harness-blueprint`）

面向产品经理、解决方案架构师与研发团队的 **DeepSeek Harness (`^0.3.0-rc.3`) 原生插件版 Agent 产品蓝图工作台**。  
把一句话想法、对话记录、PRD 文档或已有本地代码，转化为**可拍板、可试玩、可交研发**的完整 Agent 产品方案。

![产品蓝图工作台首页](./docs/guide-images/02-home.png)

## 详细文档导航

- 📖 **[产品说明与底层逻辑（PRODUCT.md）](./PRODUCT.md)** — 产品定位、Model + Harness 核心方法论、`14 特征 → s01–s17` 确定性选型规则、机械自检、硬权限沙盒与多租户架构详解。
- 🚀 **[安装、配置与图文使用指南（GUIDE.md）](./GUIDE.md)** — DSH 界面一键安装步骤、模型与速度档位配置、全流程实机截图教程与常见问题排查。

---

## 30 秒一键安装（零命令行 / 零 Python / 免编译）

1. 打开 **DeepSeek Harness** 桌面端（`>= 0.3.0-rc.3`），点击左侧 **「插件」** → 右上角 **「+ 添加插件」**。
2. 粘贴以下仓库地址并确认安装：
   ```text
   github:lizilong0326/dsh-harness-blueprint
   ```
3. 按 **`⌘Q` 完全退出并重新打开 DeepSeek Harness**，在最左侧边栏点击 **「蓝图工作台」** 即可体验（首次启动内置 5 步聚光灯引导教程）。

> 命令行安装（macOS 桌面端）：
> ```bash
> "/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh" \
>   plugin --profile desktop add "github:lizilong0326/dsh-harness-blueprint"
> ```

---

## 核心特性一览

- **纯 Node.js 原生 DSH 插件**：零运行时第三方依赖，直接复用 DSH `llm`、`agentDefaultModel`、`webServer`、`tools`、`skills`、`directoryPicker`、`uiWorkspace` 与浅/深色主题。
- **3 种发起入口 + 首次引导**：支持「直接写想法 / 拖入文档」「AI 2–6 轮对话梳理」「本地项目只读体检」，首次打开自动触发 5 步聚光灯引导（随时可点 `?` 重看）。
- **快速 / 标准 / 深度三档提速**：默认「标准」兼顾严谨与速度；主模型为深度思考模型时自动分流快模型跑轻量步骤，大白话问题改写后台异步刷新不阻塞交付；左下角侧边栏随时切换模型。
- **实时直线「执行路径」侧边栏**：生成中自动展开、完成后自动收起，直观呈现每步进度、耗时与 `s01–s17` 能力矩阵。
- **可拍板、可试玩、可交接 4 步闭环**：
  - `01 看蓝图`：Agent 适配度判断、大白话六维规格表、可点击能力百科抽屉；
  - `02 拍板与修订`：业务/研发待确认自动分流 + 「帮我想想」AI 选项 + 升版稳态保护与任意两版对比；
  - `03 沙盒试玩`：代码层硬性拦截 `ask / deny` 权限，试玩反馈一键带入修订；
  - `04 完整资料与交付`：同源导出产品评审稿、方案汇报稿、`PRD.md` 与带敏感信息预检的研发交接包 `.zip`。
- **企业级 AgentOS Web 就绪**：内置 `deploymentMode: "hosted"` 多租户与个人数据隔离底座（`src/host/scope.js`），平滑支持后续企业托管部署。

---

## 开发与验证

```bash
pnpm install        # 安装开发与构建依赖
npm run build       # 构建 dist/client.js
npm run check       # 语法、manifest、外部 require 与 CSS 隔离门禁
npm test            # 运行全部自包含单元测试
```

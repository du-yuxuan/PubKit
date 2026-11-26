# 贡献指南

感谢你愿意改进 PubKit。这是一个 Public Beta 项目，维护者会优先处理「只填不发」红线、数据安全和平台适配问题。

## 环境

- Node.js **20 或更高**（CI 覆盖 20 / 22）。
- Chrome 或 Chromium 系浏览器（跑真实 E2E 时需要；版本尽量新）。
- Git。
- 不需要真实的小红书 / X / 公众号账号；单元测试与 E2E 都使用本地假页面。

## 第一次跑起来

```bash
cd tests
npm install
npm test
```

`npm test` 等同 `node run-unit.js`，会先做语法门，再从真实的 `plugin/content/content.js` 抽取函数源码做回归。

真实 Chrome 的 E2E：

```bash
cd tests
npm install
node e2e/run-e2e.js
```

E2E 会起本地 HTTPS 服务，用 `--host-resolver-rules` 把平台域名指向 `127.0.0.1`。它不需要真实平台登录态，但需要本机能被 puppeteer 拉起 Chrome / Chromium。首次运行前先生成自签证书（`tests/e2e/certs/cert.pem` + `key.pem`，不随仓库分发）：

```bash
mkdir -p tests/e2e/certs
openssl req -x509 -newkey rsa:2048 -nodes -days 365 \
  -keyout tests/e2e/certs/key.pem -out tests/e2e/certs/cert.pem \
  -subj "/CN=mp.weixin.qq.com" \
  -addext "subjectAltName=DNS:mp.weixin.qq.com"
```

## 常用检查

```bash
# 文档里的相对链接是否都能找到目标
node tests/check-doc-links.js

# 构建三个可发布 zip（不构建站点）
node tools/build-release.mjs --no-site

# 构建完整包（只收公开文档）
node tools/build-bundle.mjs --public
```

发布前请确认以上命令全部成功。

## 代码风格

- 跟随现有文件的风格：2 空格缩进、单引号、语句结尾分号。
- 不引入新的运行时依赖。扩展、宿主与 Skill 的运行时只使用浏览器 API、Node 内置模块和仓库里已有的文件。
- 测试依赖（jsdom / puppeteer）只用于开发与 CI，不随扩展或 Skill 分发。
- 注释与用户可见文案保持中文；变量名、函数名与协议字段用英文。
- 修改平台规则时，先改 `plugin/background/platform-adapters.js`（唯一事实源），再同步 `skill/pubkit/lib/platforms.js` 的只读镜像；仓库里的跨文件测试会锁死两边。
- 修改用户可见行为时，同步更新相关文档与 `CHANGELOG.md`。

## PR 检查清单

提交 Pull Request 前请逐条确认：

- [ ] **只填不发**：没有新增任何点击「发表 / 发布 / 群发 / Post」的路径。公众号保存草稿仍然只允许兼容预览页（例如 mpdesign）浮动按钮那个入口，且只点保存类按钮。
- [ ] **外部白名单默认拒绝**：没有放宽 `pubkitExternalOrigins` 的默认行为；第三方网页仍然只能投递，不能发布。
- [ ] **没有遥测**：没有新增分析、埋点、远程日志、远程配置或向开发者服务器发送内容。
- [ ] **测试先红后绿**：新增行为有对应测试；修复缺陷时先让测试复现失败，再修到通过。不要只改断言来「通过」。
- [ ] **文档同步**：命令、上限、平台行为、隐私说明有变化时，相关文档已更新；`node tests/check-doc-links.js` 通过。
- [ ] **不提交生成物**：没有提交 `node_modules/`、`release/`、`public/`、`dist/`、`*.zip`、证书、`.env*` 或本机宿主注册产物。
- [ ] **没有密钥**：没有提交 token、私钥、cookie、账号截图或真实稿件。
- [ ] **范围克制**：一个 PR 尽量只做一件事；平台适配改动附上来源（平台文档、真机记录或测试证据），不凭猜测改选择器。

## 贡献的授权

除非你另有书面说明，你提交的贡献按本项目的 [PolyForm Noncommercial 1.0.0](LICENSE) 授权。你确认自己有权提交这些代码，并且提交内容不包含第三方的保密信息或与项目许可证不兼容的代码。

如果你希望把贡献用于商业授权场景，请在 PR 中说明；维护者会单独确认。

## 行为准则

参与本项目即表示你同意遵守 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)。

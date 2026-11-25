# 第三方声明

PubKit 的运行时只使用浏览器 API、Node.js 内置模块和本仓库自带的代码，不包含第三方运行时依赖。下面列出项目中实际使用的第三方设计资产与开发依赖。

## weui 2.6.26

- 用途：插件面板与 popup 的视觉令牌（颜色、圆角、字号、间距等）取自 weui 2.6.26 的**最小子集**。
- 许可证：MIT。
- 来源：<https://github.com/weui/weui>
- 说明：仓库只 vendor 令牌字值，不打包 weui 的 CSS，也没有运行时 CDN 依赖。weui 的版权归其作者所有；本项目不声称对 weui 拥有任何权利。

## Feather Icons

- 用途：popup 与正文面板里的内联 SVG 图标（`mail`、`message-circle`、`upload`、`file-text` 等 path 形状取自或改编自 Feather Icons）。
- 许可证：MIT。
- 版权：Copyright (c) 2013-2023 Cole Bemis。
- 来源：<https://feathericons.com/>、<https://github.com/feathericons/feather>
- 说明：图标以 path 直接内联在 HTML / JS 中，不打包 Feather 的运行时、字体或图标文件。

<details>
<summary>MIT 许可证全文</summary>

```text
The MIT License (MIT)

Copyright (c) 2013-2023 Cole Bemis

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

</details>

## jsdom

- 用途：开发与测试依赖，用于在 Node 里模拟 DOM。
- 许可证：MIT。
- 来源：<https://github.com/jsdom/jsdom>
- 说明：仅用于测试，不随扩展或 Skill 分发。

## puppeteer

- 用途：开发与测试依赖，用于驱动真实 Chrome / Chromium 跑 E2E。
- 许可证：Apache-2.0。
- 来源：<https://github.com/puppeteer/puppeteer>
- 说明：仅用于测试，不随扩展或 Skill 分发。

## Contributor Covenant 2.1

- 用途：`CODE_OF_CONDUCT.md` 的正文。
- 许可证：CC BY 4.0。
- 来源：<https://www.contributor-covenant.org/version/2/1/code_of_conduct.html>
- 说明：正文按官方版本使用，并按许可证要求保留出处与链接。

## 许可证本身

本项目自己的代码与文档以 [PolyForm Noncommercial 1.0.0](LICENSE) 发布。PolyForm 许可证正文来自 PolyForm Project 的官方文本，未做改写；它不是第三方软件依赖。

如果你认为本仓库遗漏了某个第三方声明，请提 issue 指出具体文件与来源。

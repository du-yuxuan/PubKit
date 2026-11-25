// Real-Chrome E2E for convertStylesToInline - the largest single code path in
// content.js (a ~220 line CSS parser) that previously had jsdom coverage only.
// Only a real page proves the parts that depend on browser behaviour:
// querySelectorAll on the container, style attribute serialization order and
// how the surviving inline styles survive WeChat's contenteditable.
const puppeteer = require("puppeteer");
const path = require("path");
const https = require("https");
const fs = require("fs");
const H = require("./lib/fresh-editor.js");

const EXT = path.join(__dirname, "..", "..", "plugin");
const HOST = "mp.weixin.qq.com";
const CERT_DIR = path.join(__dirname, "certs");
const NL = String.fromCharCode(10);
const Q = String.fromCharCode(34);

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log("  PASS " + name); }
  else { fail++; console.log("  FAIL " + name + (extra !== undefined ? "  >> " + extra : "")); }
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// Injects one html sample and returns the editor markup.
//
// The injection pipeline is **async**: the product walks a ladder
// (probeEditorIsReady → 主世界 describe → 组件 setContent →
// ProseMirror dispatch → 官方 JSAPI → execCommand 回退) and only after
// `await injectHTML()` resolves does it set injected=true and flip the
// button label to 「清空内容」. That label is the product's own
// "the content has landed" signal.
//
// The old version slept a fixed 600ms and read the editor straight away,
// so every case read the PREVIOUS case's markup, and its second click hit
// a button that still said 「注入到正文」 → it started a *second* injection
// instead of clearing.
//
// Now: inject → wait for the real completion signal → read → clear → wait
// for the pristine editor again.
async function cycle(page, html) {
  const r = await H.injectAndWait(page, html);
  if (!r.ok) {
    console.log("  [cycle] inject not confirmed: " + (r.error || "") + "  (label=" + r.label + ")");
  }
  const out = r.html;
  if (r.label.indexOf("清空") >= 0) {
    // The button is in its 「清空内容」 state → clicking it clears the
    // editor, and the label goes back to 「注入到正文」.
    const c = await H.clearAndWait(page);
    if (!c.ok) {
      console.log("  [cycle] clear not confirmed: " + (c.error || "") + "  (label=" + c.label + ")");
    }
  } else {
    // The injection never confirmed (the button still offers 「注入到正文」),
    // so clicking it would inject *again* instead of clearing. Wipe the
    // editor directly so the next case still starts from a pristine one.
    console.log("  [cycle] editor wiped by hand (nothing was injected)");
    await page.evaluate(() => {
      const pm = document.querySelector(".ProseMirror");
      if (pm) pm.innerHTML = '<section><span leaf=""><br class="ProseMirror-trailingBreak"></span></section>';
    });
  }
  return out;
}

async function main() {
  const server = https.createServer({
    key: fs.readFileSync(CERT_DIR + "/key.pem"),
    cert: fs.readFileSync(CERT_DIR + "/cert.pem")
  }, (req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(H.editorHtml());
  }).listen(0);
  await new Promise(r => server.once("listening", r));
  const port = server.address().port;

  const browser = await puppeteer.launch({
    headless: "new",
    args: [
      "--no-sandbox", "--disable-setuid-sandbox", "--no-proxy-server",
      "--disable-extensions-except=" + EXT,
      "--load-extension=" + EXT,
      "--ignore-certificate-errors",
      "--host-resolver-rules=MAP " + HOST + " 127.0.0.1:" + port
    ],
    protocolTimeout: 60000
  });

  const page = await browser.newPage();
  const errs = [];
  page.on("pageerror", e => errs.push("pageerror: " + e.message));
  page.on("console", m => {
    if (m.type() !== "error") return;
    const t = m.text();
    if (t.indexOf("Failed to load resource") >= 0) return;
    errs.push("console: " + t);
  });

  await page.goto(H.editorUrl(), { waitUntil: "load" });
  await sleep(1800);

  console.log("--- stylesheet rules land as inline styles ---");
  const CSS = [
    ".box { color: red; }",
    "@media (max-width: 480px) { .box { font-size: 12px; } }",
    ".card { padding: 10px; } .card h2 { margin: 0; }",
    "@keyframes spin { from { transform: rotate(0) } to { transform: rotate(360deg) } }",
    "/* comment */ .dup { color: blue; }"
  ].join(NL);
  const MAIN =
    "<div class=" + Q + "box card" + Q + "><h2>H</h2><p class=" + Q + "dup" + Q + ">P</p></div>" +
    "<style>" + CSS + "</style>";
  const main = await cycle(page, MAIN);
  console.log("  editor: " + main);

  check("style block removed from editor", main.indexOf("<style") < 0, main);
  check("simple selector applied", /<div class="box card" style="[^"]*color: red/.test(main), main);
  check("multi-selector rule applied", /<div class="box card" style="[^"]*padding-top: 10px/.test(main), main);
  check("@media inner rule applied", main.indexOf("font-size: 12px") >= 0, main);
  check("@media prelude text not leaked", main.indexOf("max-width") < 0, main);
  check("descendant selector applied", /<h2 style="[^"]*margin-top: 0/.test(main), main);
  check("comment before selector still applies", /<p class="dup" style="[^"]*color: blue/.test(main), main);
  check("@keyframes body dropped", main.indexOf("rotate") < 0, main);
  check("@keyframes name dropped", main.indexOf("spin") < 0, main);
  check("content text survives", main.indexOf(">H<") >= 0 && main.indexOf(">P<") >= 0, main);

  console.log("--- existing inline style wins over the stylesheet ---");
  const inline =
    "<p class=" + Q + "x" + Q + " style=" + Q + "color: green" + Q + ">A</p>" +
    "<style>.x { color: red; }</style>";
  const inlineOut = await cycle(page, inline);
  console.log("  editor: " + inlineOut);
  check("inline style not overwritten by stylesheet", inlineOut.indexOf("color: green") >= 0 && inlineOut.indexOf("color: red") < 0, inlineOut);

  console.log("--- unsupported selector is skipped, other rules still apply ---");
  const bad =
    "<p class=" + Q + "y" + Q + ">B</p>" +
    "<style>.x >>> { color: pink; } .y { font-weight: bold; }</style>";
  const badOut = await cycle(page, bad);
  console.log("  editor: " + badOut);
  check("unsupported selector skipped", badOut.indexOf("pink") < 0, badOut);
  check("sibling rule after bad selector applied", badOut.indexOf("font-weight: bold") >= 0, badOut);

  console.log("--- later rule of the same selector wins ---");
  const dup =
    "<p class=" + Q + "z" + Q + ">C</p>" +
    "<style>.z { color: red; } .z { color: blue; }</style>";
  const dupOut = await cycle(page, dup);
  console.log("  editor: " + dupOut);
  check("later declaration wins", dupOut.indexOf("color: blue") >= 0 && dupOut.indexOf("color: red") < 0, dupOut);

  console.log("--- html without a style block passes through ---");
  const plain = await cycle(page, "<p>NoStyle</p>");
  console.log("  editor: " + plain);
  check("plain html injected unchanged", plain.indexOf("NoStyle") >= 0, plain);
  check("no style attribute added", plain.indexOf("style=") < 0, plain);

  check("no page errors", errs.length === 0, errs.join(" | "));

  await browser.close();
  server.close();
  console.log("");
  console.log("RESULT: " + pass + " passed, " + fail + " failed");
  process.exit(fail ? 1 : 0);
}

main().catch(e => { console.error("FATAL", e); process.exit(2); });

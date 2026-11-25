// Real-Chrome oracle for convertStylesToInline.
//
// The earlier suites checked that *a* style attribute appears. This one checks
// that the inliner produces the SAME computed style a real browser would
// compute from the very same html + <style>. The oracle is getComputedStyle:
// every case is rendered twice in one live page, once as raw html + <style>
// (the browser's own answer) and once as convertStylesToInline output (ours),
// and the two computed values are compared.
//
// This is what caught the three real defects found in round 7:
//   * specificity was ignored, so #a{color:red} .a{color:blue} rendered blue
//   * !important did not participate in the cascade at all
//   * shorthands were not expanded, so padding/margin/border fought each other
// Each was invisible to jsdom (no cascade) and to string-match assertions
// ("color: red" is present whether or not it wins). Only comparing computed
// values distinguishes a winner from a loser.
//
// A handful of cases are additionally pushed through the real extension UI to
// prove the shipped pipeline agrees with the extracted-function oracle.
const puppeteer = require("puppeteer");
const path = require("path");
const https = require("https");
const fs = require("fs");
const H = require("./lib/fresh-editor.js");

const EXT = path.join(__dirname, "..", "..", "plugin");
const HOST = "mp.weixin.qq.com";
const CERT_DIR = path.join(__dirname, "certs");
const EXTRACTED = fs.readFileSync(path.join(__dirname, "..", "_extracted.js"), "utf8");
const Q = String.fromCharCode(34);

// Every entry: html + <style>, the selector that picks the element under test
// from the resulting fragment, and the computed properties to compare.
const CASES = [
  { name: "id beats class", css: "#a { color: red } .a { color: blue }",
    html: "<div id=" + Q + "a" + Q + " class=" + Q + "a" + Q + ">x</div>", target: "div", props: ["color"] },
  { name: "class beats element", css: "div { color: red } .a { color: blue }",
    html: "<div class=" + Q + "a" + Q + ">x</div>", target: "div", props: ["color"] },
  { name: "element beats universal", css: "div { color: red } * { color: blue }",
    html: "<div>x</div>", target: "div", props: ["color"] },
  { name: "two classes beat one", css: ".a { color: red } .a.b { color: blue }",
    html: "<div class=" + Q + "a b" + Q + ">x</div>", target: "div", props: ["color"] },
  { name: "descendant adds specificity", css: ".box p { color: red } .p { color: blue }",
    html: "<div class=" + Q + "box" + Q + "><p class=" + Q + "p" + Q + ">x</p></div>", target: "p", props: ["color"] },
  { name: "pseudo-class adds specificity", css: ".f:first-child { color: red } .f { color: blue }",
    html: "<div><span class=" + Q + "f" + Q + ">x</span></div>", target: "span", props: ["color"] },
  { name: ":not() adds specificity", css: ".a:not(.b) { color: red } .a { color: blue }",
    html: "<div class=" + Q + "a" + Q + ">x</div>", target: "div", props: ["color"] },
  { name: ":is() takes its strongest argument", css: ":is(#a, .b) { color: red } .c { color: blue }",
    html: "<div id=" + Q + "a" + Q + " class=" + Q + "b c" + Q + ">x</div>", target: "div", props: ["color"] },
  { name: "same selector, later wins", css: ".a { color: red } .a { color: blue }",
    html: "<div class=" + Q + "a" + Q + ">x</div>", target: "div", props: ["color"] },
  { name: "sheet important beats later plain", css: ".a { color: blue !important } .a { color: red }",
    html: "<div class=" + Q + "a" + Q + ">x</div>", target: "div", props: ["color"] },
  { name: "sheet important beats plain inline", css: ".a { color: blue !important }",
    html: "<div class=" + Q + "a" + Q + " style=" + Q + "color: red" + Q + ">x</div>", target: "div", props: ["color"] },
  { name: "inline important beats sheet", css: ".a { color: blue !important }",
    html: "<div class=" + Q + "a" + Q + " style=" + Q + "color: red !important" + Q + ">x</div>", target: "div", props: ["color"] },
  { name: "plain inline beats plain rule", css: ".a { color: blue }",
    html: "<div class=" + Q + "a" + Q + " style=" + Q + "color: red" + Q + ">x</div>", target: "div", props: ["color"] },
  { name: "id important beats higher plain spec", css: "#a { color: red !important } .b { color: blue }",
    html: "<div id=" + Q + "a" + Q + " class=" + Q + "b" + Q + ">x</div>", target: "div", props: ["color"] },
  { name: "shorthand then longhand", css: ".a { padding: 10px } .a { padding-left: 5px }",
    html: "<div class=" + Q + "a" + Q + ">x</div>", target: "div",
    props: ["paddingLeft", "paddingTop", "paddingRight", "paddingBottom"] },
  { name: "longhand then shorthand", css: ".a { padding-left: 5px } .a { padding: 10px }",
    html: "<div class=" + Q + "a" + Q + ">x</div>", target: "div",
    props: ["paddingLeft", "paddingTop", "paddingRight", "paddingBottom"] },
  { name: "margin shorthand then longhand", css: ".a { margin: 4px } .a { margin-top: 1px }",
    html: "<div class=" + Q + "a" + Q + ">x</div>", target: "div",
    props: ["marginTop", "marginLeft", "marginRight", "marginBottom"] },
  { name: "padding 3 values", css: ".a { padding: 1px 2px 3px }",
    html: "<div class=" + Q + "a" + Q + ">x</div>", target: "div",
    props: ["paddingTop", "paddingRight", "paddingBottom", "paddingLeft"] },
  { name: "padding 2 values", css: ".a { padding: 5px 9px }",
    html: "<div class=" + Q + "a" + Q + ">x</div>", target: "div",
    props: ["paddingTop", "paddingRight", "paddingBottom", "paddingLeft"] },
  { name: "gap shorthand then longhand", css: ".a { gap: 4px } .a { row-gap: 9px }",
    html: "<div class=" + Q + "a" + Q + ">x</div>", target: "div", props: ["rowGap", "columnGap"] },
  { name: "overflow shorthand", css: ".a { overflow: hidden auto }",
    html: "<div class=" + Q + "a" + Q + ">x</div>", target: "div", props: ["overflowX", "overflowY"] },
  { name: "border shorthand then longhand", css: ".a { border: 1px solid red } .a { border-top-width: 4px }",
    html: "<div class=" + Q + "a" + Q + ">x</div>", target: "div",
    props: ["borderTopWidth", "borderLeftWidth", "borderTopStyle", "borderTopColor"] },
  { name: "inline shorthand beats rule longhand", css: ".a { padding-left: 5px }",
    html: "<div class=" + Q + "a" + Q + " style=" + Q + "padding: 10px" + Q + ">x</div>", target: "div",
    props: ["paddingLeft", "paddingTop"] },
  { name: "unrecognised shorthand kept whole", css: ".a { transition: color 2s ease-in }",
    html: "<div class=" + Q + "a" + Q + ">x</div>", target: "div", props: ["transitionDuration"] }
];

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log("  PASS " + name); }
  else { fail++; console.log("  FAIL " + name + (extra !== undefined ? "  >> " + extra : "")); }
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// Pushes one html sample through the real extension UI and returns the
// editor markup.
//
// The injection pipeline is **async**: the product only flips the button to
// 「清空内容」 after `await injectHTML()` resolves, and that label is the
// product's own "the content has landed" signal. The old version slept a
// fixed 600ms and read the editor straight away, so every case read the
// PREVIOUS case's markup, and its second click hit a button that still said
// 「注入到正文」 → it started a *second* injection instead of clearing.
//
// Now: inject → wait for the real completion signal → read → clear → wait
// for the pristine editor again.
//
// Only the three "shipped pipeline" cases below go through here; the 25
// getComputedStyle oracle cases never touch the extension UI.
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
    protocolTimeout: 90000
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

  console.log("--- computed style: browser vs inliner ---");
  for (const c of CASES) {
    const r = await page.evaluate((css, html, src, target, props) => {
      // Browsers answer first: render html + <style> and read the truth.
      const host = document.createElement("div");
      document.body.appendChild(host);
      const truthWrap = document.createElement("div");
      truthWrap.innerHTML = html + "<style>" + css + "</style>";
      host.appendChild(truthWrap);
      const truthEl = truthWrap.querySelector(target);
      const truth = props.map(p => getComputedStyle(truthEl)[p]).join("|");

      // Then ask the inliner, and read the answer back through the same API.
      const fn = new Function(src + "; return convertStylesToInline;")();
      const inlined = fn("<section>" + html + "<style>" + css + "</style></section>");
      const oursWrap = document.createElement("section");
      oursWrap.innerHTML = inlined;
      host.appendChild(oursWrap);
      const oursEl = oursWrap.querySelector(target);
      const got = props.map(p => getComputedStyle(oursEl)[p]).join("|");
      const style = oursEl ? (oursEl.getAttribute("style") || "") : "<no element>";
      host.remove();
      return { truth: truth, got: got, style: style };
    }, c.css, c.html, EXTRACTED, c.target, c.props);

    check(c.name, r.truth === r.got, "want=" + r.truth + " got=" + r.got + "  [" + r.style + "]");
  }

  console.log("--- the shipped pipeline agrees with the oracle ---");
  // Push representative cases through the real extension UI. These only assert
  // that the injected editor markup carries the winning value, because that is
  // what a reader actually sees; the exact per-property comparison above is the
  // authoritative check.
  const PIPELINE = [
    { name: "id selector wins in the editor",
      html: "<div id=" + Q + "k" + Q + " class=" + Q + "v" + Q + ">A</div>" +
            "<style>.v { color: blue } #k { color: red }</style>",
      want: "color: red", not: "color: blue" },
    { name: "important rule wins in the editor",
      html: "<div class=" + Q + "w" + Q + " style=" + Q + "color: green" + Q + ">B</div>" +
            "<style>.w { color: blue !important }</style>",
      want: "color: blue", not: "color: green" },
    { name: "shorthand expansion wins in the editor",
      html: "<div class=" + Q + "sh" + Q + ">C</div>" +
            "<style>.sh { padding: 10px } .sh { padding-left: 5px }</style>",
      want: "padding-left: 5px", not: "padding: 10px" }
  ];
  for (const c of PIPELINE) {
    const out = await cycle(page, c.html);
    check(c.name, out.indexOf(c.want) >= 0 && out.indexOf(c.not) < 0, out);
  }

  check("no page errors", errs.length === 0, errs.join(" | "));

  await browser.close();
  server.close();
  console.log("");
  console.log("RESULT: " + pass + " passed, " + fail + " failed");
  process.exit(fail ? 1 : 0);
}

main().catch(e => { console.error("FATAL", e); process.exit(2); });

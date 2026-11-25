// convertStylesToInline must honour the CSS cascade: for the same property a
// later stylesheet rule beats an earlier one, and @media rules that appear
// after a plain rule must win too. Only the author's own inline style outranks
// the stylesheet.
//
// Regression: the rules used to be applied in document order with
// Object.assign({}, styles, existing), which made the FIRST rule win and made
// @media overrides useless whenever the base rule came later in the sheet.
const H = require("./harness.js");
const w = H.makeDom();
const fs = require("fs");
w.eval(fs.readFileSync("_extracted.js", "utf8"));
const Q = String.fromCharCode(34);
const conv = h => w.convertStylesToInline(h);
const p = cls => "<p class=" + Q + cls + Q + ">X</p>";

console.log("--- cascade: same property, later rule wins ---");
let out = conv(p("a") + "<style>.a { color: red; } .a { color: blue; }</style>");
H.checkContains("later rule wins", out, "color: blue");
H.checkNotContains("earlier rule dropped", out, "color: red");

out = conv(p("b") + "<style>.b { color: red; } .b { color: blue; } .b { color: teal; }</style>");
H.checkContains("last of three rules wins", out, "color: teal");
H.checkNotContains("middle rule dropped", out, "color: blue");
H.checkNotContains("first rule dropped", out, "color: red");

console.log("--- cascade: @media after the base rule wins ---");
out = conv(p("m") + "<style>.m { color: red; } @media (max-width:480px){ .m { color: blue; } }</style>");
H.checkContains("media overrides earlier base rule", out, "color: blue");
H.checkNotContains("base rule dropped", out, "color: red");

console.log("--- cascade: base rule after @media still loses ---");
out = conv(p("n") + "<style>@media (max-width:480px){ .n { color: blue; } } .n { color: red; }</style>");
H.checkContains("later base rule beats earlier media", out, "color: red");
H.checkNotContains("media value dropped", out, "color: blue");

console.log("--- cascade: different properties accumulate ---");
out = conv(p("d") + "<style>.d { color: red; } .d { font-weight: bold; }</style>");
H.checkContains("first property kept", out, "color: red");
H.checkContains("second property added", out, "font-weight: bold");

console.log("--- cascade: inline style still beats every rule ---");
out = conv("<p class=" + Q + "i" + Q + " style=" + Q + "color: green" + Q + ">X</p>" +
  "<style>.i { color: red; } .i { color: blue; }</style>");
H.checkContains("inline style survives", out, "color: green");
H.checkNotContains("earlier rule dropped", out, "color: red");
H.checkNotContains("later rule dropped", out, "color: blue");

console.log("--- cascade: inline style adds to, not replaces ---");
out = conv("<p class=" + Q + "j" + Q + " style=" + Q + "color: green" + Q + ">X</p>" +
  "<style>.j { font-size: 14px; }</style>");
H.checkContains("inline kept alongside rule", out, "color: green");
H.checkContains("rule applied next to inline", out, "font-size: 14px");

console.log("--- cascade: specificity is not modelled, document order only ---");
// .a and p both match; the later rule wins on the shared property.
out = conv("<p class=" + Q + "s" + Q + ">X</p><style>p { color: gray; } .s { color: black; }</style>");
H.checkContains("later selector wins", out, "color: black");

console.log("--- cascade: element with no style attribute is untouched ---");
out = conv("<p class=" + Q + "u" + Q + ">X</p><style>.q { color: red; }</style>");
H.checkNotContains("unmatched element gets no style attr", out, "style=");

console.log("");
H.summary();

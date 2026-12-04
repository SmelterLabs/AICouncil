// Shared by index.html and session.html: member identity, safe markdown, and
// the readers that pull structure out of what the models wrote.

const Council = (() => {
  const MEMBERS = {
    gemini: { name: "Gemini", color: "var(--gemini)" },
    claude: { name: "Claude", color: "var(--claude)" },
    gpt: { name: "GPT", color: "var(--gpt)" },
    grok: { name: "Grok", color: "var(--grok)" },
  };
  // The debate formats, in the order the home page offers them. Times are
  // measured on real runs; see TECHNICAL-GUIDE -> Modes.
  const MODES = {
    quick: { name: "Quick", time: "About 3 minutes", text: "Opening answers and one round of critique, kept short. No premortem. For a fast gut check." },
    standard: { name: "Standard", time: "About 5 minutes", text: "Private premortem, opening answers, anonymous critique, then the chair's synthesis. For most questions." },
    deep: { name: "Deep", time: "About 10 minutes", text: "The chair gives each member a different way of reasoning, then adds a reflection round and assumption maps. For decisions you can't afford to get wrong." },
    forecast: { name: "Forecast", time: "About 7 minutes", text: "Every member estimates the same number before and after the critiques, and the chair forecasts from them. For predictions and estimates." },
    premortem: { name: "Premortem", time: "About 4 minutes", text: "For a decision already made: each member writes how it fails, and the chair ranks the risks." },
  };
  const name = (m) => (MEMBERS[m] ? MEMBERS[m].name : m);
  const color = (m) => (MEMBERS[m] ? MEMBERS[m].color : "var(--soft)");

  const esc = (s) =>
    String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  // ---------- markdown (model text is escaped before any tag is added) ----------

  function inline(text) {
    let s = esc(text);
    const code = [];
    s = s.replace(/`([^`\n]+)`/g, (_, c) => `\u0000${code.push(c) - 1}\u0000`);
    s = s.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
    s = s.replace(/(^|[\s(])(https?:\/\/[^\s<)]+[^\s<).,;:!?])/g, '$1<a href="$2" target="_blank" rel="noopener noreferrer">$2</a>');
    s = s.replace(/\*\*([^*\n]+(?:\*[^*\n]+)*?)\*\*/g, "<strong>$1</strong>");
    s = s.replace(/(^|[\s(>])\*([^*\s][^*\n]*?)\*(?=[\s).,;:!?<]|$)/g, "$1<em>$2</em>");
    return s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${code[i]}</code>`);
  }

  const LIST_ITEM = /^(\s*)([-*+]|\d{1,3}[.)])\s+(.*)$/;
  const indentOf = (line) => line.match(/^\s*/)[0].replace(/\t/g, "    ").length;

  function renderList(nodes) {
    const tag = nodes[0].ordered ? "ol" : "ul";
    const items = nodes
      .map((n) => `<li>${inline(n.text)}${n.children.length ? renderList(n.children) : ""}</li>`)
      .join("");
    return `<${tag}>${items}</${tag}>`;
  }

  function md(src) {
    const lines = String(src).replace(/\r/g, "").split("\n");
    const out = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) { i++; continue; }

      if (/^\s*```/.test(line)) {
        const body = [];
        i++;
        while (i < lines.length && !/^\s*```/.test(lines[i])) body.push(lines[i++]);
        i++;
        out.push(`<pre><code>${esc(body.join("\n"))}</code></pre>`);
        continue;
      }
      const heading = line.match(/^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/);
      if (heading) {
        out.push(`<h${heading[1].length <= 2 ? 4 : 5}>${inline(heading[2].replace(/^\*\*(.*)\*\*$/, "$1"))}</h${heading[1].length <= 2 ? 4 : 5}>`);
        i++;
        continue;
      }
      if (/^\s*([-*_])\s*(\1\s*){2,}$/.test(line)) { out.push("<hr>"); i++; continue; }

      if (line.includes("|") && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
        const cells = (l) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
        const head = cells(line);
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].includes("|") && lines[i].trim()) rows.push(cells(lines[i++]));
        out.push(
          `<div class="table-wrap"><table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join("")}</tr></thead><tbody>${rows
            .map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`)
            .join("")}</tbody></table></div>`
        );
        continue;
      }
      if (/^\s*>/.test(line)) {
        const body = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) body.push(lines[i++].replace(/^\s*>\s?/, ""));
        out.push(`<blockquote>${md(body.join("\n"))}</blockquote>`);
        continue;
      }
      if (LIST_ITEM.test(line)) {
        const root = { indent: -1, children: [] };
        const stack = [root];
        while (i < lines.length) {
          const l = lines[i];
          const item = l.match(LIST_ITEM);
          if (item) {
            const indent = indentOf(l);
            while (stack[stack.length - 1].indent >= indent) stack.pop();
            const node = { indent, ordered: /\d/.test(item[2]), text: item[3], children: [] };
            stack[stack.length - 1].children.push(node);
            stack.push(node);
          } else if (!l.trim()) {
            const next = lines.slice(i + 1).find((x) => x.trim());
            if (!next || !(LIST_ITEM.test(next) || indentOf(next) >= 2)) break;
          } else if (indentOf(l) >= 2 && stack.length > 1) {
            stack[stack.length - 1].text += " " + l.trim();
          } else break;
          i++;
        }
        out.push(renderList(root.children));
        continue;
      }
      const para = [];
      while (
        i < lines.length && lines[i].trim() &&
        !LIST_ITEM.test(lines[i]) && !/^\s*```|^\s{0,3}#{1,6}\s|^\s*>/.test(lines[i])
      ) para.push(lines[i++].trim());
      out.push(`<p>${inline(para.join(" "))}</p>`);
    }
    return out.join("");
  }

  // ---------- readers ----------

  const bare = (line) => line.replace(/[#*_`>]/g, "").trim();

  // A member's stated confidence. The stored value misses forms like
  // "**CONFIDENCE:** 7", so the text is the fallback.
  function confidenceOf(round) {
    if (round.confidence != null) return round.confidence;
    const m = round.response.match(/(?:UPDATED\s+)?CONFIDENCE\W{0,6}(\d{1,2})(?!\d)/i);
    return m && Number(m[1]) <= 10 ? Number(m[1]) : null;
  }

  const isConfidenceLine = (line) => /^(updated\s+)?confidence\b/i.test(bare(line)) && bare(line).length <= 40;
  const dropConfidenceLines = (text) => text.split("\n").filter((l) => !isConfidenceLine(l)).join("\n").trim();

  // Round 1: ANSWER / CONFIDENCE / EVIDENCE THAT WOULD CHANGE MY ANSWER.
  function splitAnswer(text) {
    const lines = text.replace(/\r/g, "").split("\n");
    const at = (re) => lines.findIndex((l) => re.test(bare(l)));
    const conf = at(/^confidence\b/i);
    const evid = at(/^evidence that would change/i);
    const cut = [conf, evid].filter((n) => n >= 0);
    if (!cut.length) return { answer: text.trim(), evidence: "" };
    const answer = lines.slice(0, Math.min(...cut)).join("\n").replace(/^\s*\**\s*answer\s*:?\s*\**\s*:?\s*/i, "").trim();
    let evidence = "";
    if (evid >= 0) {
      const rest = lines.slice(evid);
      rest[0] = rest[0].replace(/^.*?change my answer\W*/i, "");
      evidence = dropConfidenceLines(rest.join("\n"));
    }
    return { answer, evidence };
  }

  // Round 2: one part per "Response A / B" heading, plus whatever follows them.
  function splitCritique(text) {
    const lines = text.replace(/\r/g, "").split("\n");
    const heads = [];
    lines.forEach((l, i) => {
      const t = bare(l);
      const m = t.match(/^(?:critique of\s+)?response\s+([A-F])\b/i);
      if (m && t.length <= 48) heads.push({ i, letter: m[1].toUpperCase() });
    });
    if (!heads.length) return splitCritiqueProse(text);
    let tailAt = lines.length;
    for (let i = heads[heads.length - 1].i + 1; i < lines.length; i++) {
      if (/^(overall|position update|updated position|my position|net (update|effect)|bottom line|updated confidence)\b/i.test(bare(lines[i]))) {
        tailAt = i;
        break;
      }
    }
    const parts = heads.map((h, n) => ({
      letter: h.letter,
      text: dropConfidenceLines(lines.slice(h.i + 1, n + 1 < heads.length ? heads[n + 1].i : tailAt).join("\n")),
    }));
    const intro = lines.slice(0, heads[0].i).join("\n").trim();
    if (intro.length > 40) parts.unshift({ letter: null, text: intro });
    return { parts, tail: dropConfidenceLines(lines.slice(tailAt).join("\n")) };
  }

  // Grok writes no headings: its paragraphs open with "Response A's strongest claim...".
  function splitCritiqueProse(text) {
    const paras = dropConfidenceLines(text)
      .replace(/([.!?])(Response [A-F]['’]s)/, "$1\n\n$2")
      .split(/\n\s*\n/)
      .map((p) => p.trim())
      .filter(Boolean);
    const letterOf = (p) => (bare(p).match(/^Response ([A-F])\b/) || [])[1] || null;
    const last = paras.map(letterOf).reduce((at, l, i) => (l ? i : at), -1);
    if (last < 0) return { parts: [{ letter: null, text: paras.join("\n\n") }], tail: "" };
    const parts = [];
    paras.slice(0, last + 1).forEach((p) => {
      const letter = letterOf(p) || (parts.length ? parts[parts.length - 1].letter : null);
      const open = parts[parts.length - 1];
      if (open && open.letter === letter) open.text += "\n\n" + p;
      else parts.push({ letter, text: p });
    });
    return { parts, tail: paras.slice(last + 1).join("\n\n") };
  }

  // Which peer each critic saw as "Response A / B", from the chairman's prompt.
  function peerMap(rounds) {
    const map = {};
    const chair = rounds.find((r) => r.role === "synthesize");
    if (!chair) return map;
    for (const m of chair.prompt.matchAll(/\(Note for synthesizer: (\w+) saw peers as ([^)]*)\)/g)) {
      map[m[1]] = Object.fromEntries(m[2].split(",").map((p) => p.trim().split("=")));
    }
    return map;
  }

  // The chairman's five sections. Older debates have none; then only `whole` is set.
  const SECTIONS = [
    ["agree", /^what the council agrees? on$/i],
    ["clash", /^where the council clashes$/i],
    ["weak", /^weakly evidenced claims$/i],
    ["recommendation", /^recommendation$/i],
    ["confidence", /^confidence$/i],
    ["unique", /^best unique ideas?$/i],
    ["assumptions", /^assumptions behind each position$/i],
    ["wrong", /^what would prove (this|it) wrong$/i],
    ["shared", /^failure modes most members raised$/i],
    ["lone", /^failure modes only one member raised$/i],
    ["signals", /^early warning signs$/i],
  ];
  function splitSynthesis(text) {
    const result = { whole: (text || "").trim() };
    if (!text) return result;
    const lines = text.replace(/\r/g, "").split("\n");
    const marks = [];
    lines.forEach((l, i) => {
      const t = bare(l).replace(/^\d\s*[.)]\s*/, "").replace(/:$/, "").trim();
      if (t.length > 40) return;
      const hit = SECTIONS.find(([, re]) => re.test(t));
      if (hit && !marks.some((m) => m.key === hit[0])) marks.push({ key: hit[0], i });
    });
    marks.forEach((m, n) => {
      result[m.key] = lines.slice(m.i + 1, n + 1 < marks.length ? marks[n + 1].i : lines.length).join("\n").replace(/^\s*(---+|\*\*\*+)\s*$/gm, "").trim();
    });
    if (result.confidence) {
      const m = result.confidence.match(/(\d{1,2}(?:\.\d)?)\s*(?:\/|out of|of)\s*10/i) || result.confidence.match(/(?:^|[^\d.])(\d{1,2})(?![\d.]\d)/);
      if (m && Number(m[1]) <= 10) result.score = Number(m[1]);
      result.confidenceNote = result.confidence
        .replace(/^\W*(confidence(?: level)?\W*)?\d{1,2}(?:\.\d)?(\s*(\/|out of|of)\s*10)?\W*/i, "")
        .trim()
        .replace(/^[a-z]/, (c) => c.toUpperCase());
    }
    return result;
  }

  // The disagreements as separate items: a short title and the detail behind it.
  function splitItems(section) {
    const lines = section.split("\n");
    const starts = (re) => lines.map((l, i) => (re.test(l) ? i : -1)).filter((i) => i >= 0);
    const at = [/^#{2,6}\s+/, /^\d{1,2}[.)]\s+/, /^[-*]\s+/].map(starts).find((s) => s.length >= 2);
    if (!at) return null;
    return at.map((start, n) => {
      const block = lines.slice(start, n + 1 < at.length ? at[n + 1] : lines.length);
      const first = block[0].replace(/^(#{2,6}|\d{1,2}[.)]|[-*])\s+/, "");
      const bold = first.match(/^\*\*(.+?)\*\*[:.]?\s*(.*)$/);
      let title = bold ? bold[1] : first;
      let body = (bold ? [bold[2]] : []).concat(block.slice(1)).join("\n");
      if (!bold && !/^#{2,6}\s/.test(block[0]) && title.length > 110) {
        const stop = title.search(/[.?!]\s/);
        body = (stop > 0 ? title.slice(stop + 2) : "") + "\n" + body;
        title = stop > 0 ? title.slice(0, stop + 1) : title;
      }
      const depth = Math.min(...body.split("\n").filter((l) => l.trim()).map(indentOf), 99);
      body = body.split("\n").map((l) => l.slice(Math.min(depth, indentOf(l)))).join("\n").trim();
      return { title: title.replace(/[:.]$/, ""), body };
    });
  }

  // Forecast mode: "ESTIMATE: 35" in an opening answer, "UPDATED ESTIMATE: 30" in a critique.
  function estimateOf(text, updated) {
    const re = updated
      ? /UPDATED\s+ESTIMATE\W{0,4}\s*[$€£]?\s*(-?[\d,]*\.?\d+)/i
      : /(?:^|\n)[\s*#>_-]*ESTIMATE\W{0,4}\s*[$€£]?\s*(-?[\d,]*\.?\d+)/i;
    const m = String(text).match(re);
    return m ? Number(m[1].replace(/,/g, "")) : null;
  }
  const median = (v) => {
    const s = [...v].sort((a, b) => a - b);
    return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
  };

  const when = (iso, withTime) =>
    new Date(iso).toLocaleDateString("en-US", {
      month: "short", day: "numeric", year: new Date(iso).getFullYear() === new Date().getFullYear() ? undefined : "numeric",
      ...(withTime ? { hour: "numeric", minute: "2-digit" } : {}),
    });

  const confidenceBar = (score) =>
    `<div class="bar" role="img" aria-label="Confidence ${score} of 10">${Array.from({ length: 10 }, (_, i) =>
      `<i class="${i < Math.round(score) ? "on" : ""}" style="--n:${i}"></i>`).join("")}</div>`;

  return { MEMBERS, MODES, estimateOf, median, name, color, esc, md, inline, confidenceOf, splitAnswer, splitCritique, peerMap, splitSynthesis, splitItems, when, confidenceBar };
})();

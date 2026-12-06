"""
Build a DSA fine-tuning dataset (Java) from the doocs/leetcode repo (CC BY-SA 4.0).

Each example matches EXACTLY what the mini-overlay app sends the model at runtime:
  system:    SYSTEM_PROMPT (same text as local-ai.js)
  user:      Screen text:\n\"\"\"\n<problem as plain text>\n\"\"\"\n\n<APP_PROMPT>
  assistant: **Approach (...)**  ->  **Complexity**  ->  ```java code```

Usage:  python build_dataset.py <path-to-doocs-leetcode> <out-dir>
Writes train.jsonl and eval.jsonl (held-out problems, never trained on).
"""
import html, json, random, re, sys
from pathlib import Path

SYSTEM_PROMPT = (
    "You are a DSA interview assistant. You receive text read from the user's screen by OCR "
    "(it may contain small OCR mistakes). Solve the problem shown in Java. Answer in this format: "
    "the approach in 1-3 short sentences, then time and space complexity, then clean Java code. Keep it short."
)
APP_PROMPT = "Solve this problem in Java: approach, complexity, then code."

def latex_to_text(s: str) -> str:
    s = re.sub(r"\\textit\{([^}]*)\}", r"\1", s)
    s = re.sub(r"\\text(?:tt|bf|rm)?\{([^}]*)\}", r"\1", s)
    s = re.sub(r"\\(?:mathit|mathrm|mathbf|operatorname)\{([^}]*)\}", r"\1", s)
    for a, b in [(r"\le", "<="), (r"\ge", ">="), (r"\times", "*"), (r"\cdot", "*"), (r"\to", "->"),
                 (r"\neq", "!="), (r"\log", "log"), (r"\min", "min"), (r"\max", "max"), (r"\sum", "sum"),
                 (r"\lfloor", ""), (r"\rfloor", ""), (r"\lceil", ""), (r"\rceil", ""), (r"\{", "{"), (r"\}", "}"),
                 (r"\,", " "), (r"\alpha", "α"), (r"\sqrt", "sqrt"), (r"\log_2", "log"), (r"\left", ""), (r"\right", ""), (r"\ ", " "), (r"\%", "%"), (r"\&", "&"), (r"\_", "_")]:
        s = s.replace(a, b)
    s = re.sub(r"\\frac\{([^}]*)\}\{([^}]*)\}", r"(\1)/(\2)", s)
    s = s.replace(r"\bmod", "mod").replace(r"\Sigma", "Σ").replace(r"\sigma", "σ").replace(r"\pm", "±")
    s = re.sub(r"\\([a-zA-Z]+)", r"\1", s)   # any other \command -> command
    s = s.replace("$", "").replace("{", "").replace("}", "")
    return s

def html_to_text(h: str) -> str:
    h = re.sub(r"<sup>(.*?)</sup>", r"^\1", h, flags=re.S)
    h = re.sub(r"<sub>(.*?)</sub>", r"_\1", h, flags=re.S)
    h = re.sub(r"<li>", "\n- ", h)
    h = re.sub(r"</?(p|div|ul|ol|pre|br|h\d)[^>]*>", "\n", h)
    h = re.sub(r"<img[^>]*>", "", h)
    h = re.sub(r"<[^>]+>", "", h)
    h = html.unescape(h).replace("\xa0", " ")
    h = re.sub(r"[ \t]+", " ", h)
    h = re.sub(r"\n\s*\n+", "\n", h)
    return h.strip()

def parse(readme: Path):
    md = readme.read_text(encoding="utf-8", errors="ignore")
    title = re.search(r"^# \[(.+?)\]\(", md, re.M)
    desc = re.search(r"<!-- description:start -->(.*?)<!-- description:end -->", md, re.S)
    sol = re.search(r"<!-- solution:start -->(.*?)<!-- solution:end -->", md, re.S)
    if not (title and desc and sol):
        return None
    sol = sol.group(1)
    name = re.search(r"^### Solution \d+:?\s*(.*)$", sol, re.M)
    approach_name = name.group(1).strip() if name else ""
    body = re.sub(r"<!-- thinking:start -->.*?<!-- thinking:end -->", "", sol, flags=re.S)
    body = body.split("<!-- tabs:start -->")[0]
    body = re.sub(r"^### Solution.*$", "", body, flags=re.M).strip()
    java = re.search(r"#### Java\s*```java\n(.*?)```", sol, re.S)
    if not java or not body:
        return None
    body = re.sub(r"\$\$.*?\$\$", "", body, flags=re.S)          # drop multi-line display formulas
    paras = [p.strip() for p in body.split("\n\n") if p.strip()]
    cx = [p for p in paras if re.search(r"time complexity", p, re.I)]
    if not cx:
        return None
    def grab(kind):
        # "$O(...)$" with any nesting, or plain "O(...)" with balanced brackets
        m = re.search(kind + r" complexity is\s*\$([^$]+)\$", cx[0], re.I)
        if m:
            return m.group(1)
        m = re.search(kind + r" complexity is\s*(O\()", cx[0], re.I)
        if not m:
            return None
        i, depth = m.start(1) + 2, 1
        while i < len(cx[0]) and depth:
            depth += {"(": 1, ")": -1}.get(cx[0][i], 0); i += 1
        return cx[0][m.start(1):i] if depth == 0 else None
    t, sp = grab("time"), grab("space")
    if not t or not sp or not t.strip().startswith("O"):
        return None
    time_c, space_c = latex_to_text(t).strip(), latex_to_text(sp).strip()
    expl = [latex_to_text(p) for p in paras if p is not cx[0]]
    expl_text = " ".join(" ".join(expl).split())
    sents = re.split(r"(?<=[.!?])\s+", expl_text)
    short = " ".join(sents[:3]).strip()
    if len(short) < 20 or "\\" in short or "begin" in short:
        return None
    problem = latex_to_text(title.group(1)) + "\n" + html_to_text(desc.group(1))
    code = java.group(1).strip()
    head = f"**Approach{f' ({approach_name})' if approach_name else ''}:** {short}"
    answer = f"{head}\n\n**Complexity:** Time {time_c}, Space {space_c}\n\n```java\n{code}\n```"
    diff = re.search(r"^difficulty:\s*(\w+)", md, re.M)
    return {
        "id": readme.parent.name,
        "difficulty": diff.group(1) if diff else "",
        "messages": [
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": f'Screen text:\n"""\n{problem}\n"""\n\n{APP_PROMPT}'},
            {"role": "assistant", "content": answer},
        ],
    }

def main(repo, out):
    rows = []
    for readme in sorted(Path(repo, "solution").glob("*/*/README_EN.md")):
        r = parse(readme)
        if r and len(r["messages"][1]["content"]) + len(r["messages"][2]["content"]) < 7000:
            rows.append(r)
    random.Random(42).shuffle(rows)
    n_eval = 100
    ev, tr = rows[:n_eval], rows[n_eval:]
    Path(out).mkdir(parents=True, exist_ok=True)
    for name, data in [("train.jsonl", tr), ("eval.jsonl", ev)]:
        with open(Path(out, name), "w", encoding="utf-8") as f:
            for r in data:
                f.write(json.dumps(r, ensure_ascii=False) + "\n")
    print(f"{len(rows)} usable problems -> {len(tr)} train, {len(ev)} eval")

if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])

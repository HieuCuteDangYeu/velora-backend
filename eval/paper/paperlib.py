"""Building blocks for the paper build: sourced numbers, LaTeX tables, run access. Standard library only.

Every number printed anywhere is a `Num` that knows the file and row it came from. A table cell that is a number without a source,
or a text that is not a `Lab` (a label written in the code) or an `NA` (a reason), makes the build fail.
"""
from __future__ import annotations

import csv
import json
from dataclasses import dataclass, field
from pathlib import Path

import registry

REPO = registry.REPO
RESULTS = registry.RESULTS


class BuildError(Exception):
    pass


# ----------------------------------------------------------------------------------------------------------------- sourced values
@dataclass
class Num:
    value: float | int
    src: str                      # "<family>/<run>/<file> [selector] column"
    run: str                      # registry key
    digits: int = 3
    rate: bool = False            # a share in [0, 1]: interval ends are clipped

    def text(self, digits: int | None = None) -> str:
        d = self.digits if digits is None else digits
        v = min(1.0, max(0.0, self.value)) if self.rate else self.value
        return f"{v:.{d}f}"


@dataclass
class Lab:
    text: str
    raw: bool = False          # trusted LaTeX written in the code (math, daggers); never data


@dataclass
class NA:
    reason: str                   # shown as the cell text, e.g. "not computed"
    src: str                      # where the number would have been (the file that lacks it)


@dataclass
class CI:
    value: Num
    lo: Num
    hi: Num
    bold: bool = False
    digits: int = 3
    ci_digits: int = 2


@dataclass
class Registry:
    """Collects every number that reaches the output."""
    items: dict[str, dict] = field(default_factory=dict)
    runs: dict = field(default_factory=dict)

    def add(self, key: str, n: Num) -> None:
        if not n.src or not n.run:
            raise BuildError(f"number {key} has no source")
        if n.run not in self.runs:
            raise BuildError(f"number {key} comes from {n.run}, which is not a registered run")
        item = {"value": n.value, "source": n.src, "run": n.run, "commit": self.runs[n.run]["lastCommit"]}
        if key in self.items and self.items[key] != item:
            raise BuildError(f"number id {key} reused with a different value or source")
        self.items[key] = item


# ------------------------------------------------------------------------------------------------------------------- run access
class Rows:
    def __init__(self, run: "Run", fname: str, rows: list[dict]):
        self.run, self.fname, self.rows = run, fname, rows

    def where(self, **flt) -> list["Row"]:
        out = []
        for i, r in enumerate(self.rows):
            if all(str(r.get(k)) == str(v) for k, v in flt.items()):
                out.append(Row(self, i, r, flt))
        return out

    def one(self, **flt) -> "Row":
        got = self.where(**flt)
        if len(got) != 1:
            raise BuildError(f"{self.run.rel}/{self.fname}: expected one row for {flt}, found {len(got)}")
        return got[0]

    def has(self, col: str) -> bool:
        return bool(self.rows) and col in self.rows[0]

    def rows_as_list(self) -> list["Row"]:
        return [Row(self, i, r, {}) for i, r in enumerate(self.rows)]


class Row:
    def __init__(self, rows: Rows, index: int, data: dict, flt: dict):
        self.rows, self.index, self.data, self.flt = rows, index, data, flt

    def raw(self, col: str) -> str:
        if col not in self.data:
            raise BuildError(f"{self.rows.run.rel}/{self.rows.fname}: no column {col}")
        return self.data[col]

    def n(self, col: str, digits: int = 3, rate: bool = False) -> Num:
        v = self.raw(col)
        if v in ("", None):
            raise BuildError(f"{self.rows.run.rel}/{self.rows.fname} row {self.index}: column {col} is empty")
        sel = ",".join(f"{k}={v2}" for k, v2 in self.flt.items()) or f"row {self.index}"
        f = float(v)
        return Num(int(f) if f.is_integer() and digits == 0 else f, f"{self.rows.run.rel}/{self.rows.fname} [{sel}] {col}",
                   self.rows.run.rel, digits, rate)

    def has(self, col: str) -> bool:
        return self.data.get(col) not in ("", None)

    def span(self, col: str, digits: int = 1) -> tuple[Num, Num]:
        """A 'lo-hi' text cell (for example 18.4-25.9) as two sourced numbers."""
        lo, hi = self.raw(col).split("-")
        sel = ",".join(f"{k}={v2}" for k, v2 in self.flt.items()) or f"row {self.index}"
        src = f"{self.rows.run.rel}/{self.rows.fname} [{sel}] {col} (parsed)"
        return Num(float(lo), src + " lo", self.rows.run.rel, digits), Num(float(hi), src + " hi", self.rows.run.rel, digits)

    def na(self, reason: str, col: str) -> NA:
        sel = ",".join(f"{k}={v2}" for k, v2 in self.flt.items()) or f"row {self.index}"
        return NA(reason, f"{self.rows.run.rel}/{self.rows.fname} [{sel}] {col}")

    def ci(self, col: str, lo: str, hi: str, digits: int = 3, ci_digits: int = 2, rate: bool = True, bold: bool = False) -> CI:
        return CI(self.n(col, digits, rate), self.n(lo, ci_digits, rate), self.n(hi, ci_digits, rate), bold, digits, ci_digits)


class Run:
    def __init__(self, rel: str, reg: dict):
        if rel not in reg:
            raise BuildError(f"{rel} is not a registered source run")
        self.rel, self.dir = rel, RESULTS / rel
        self.used: set[str] = set()

    def csv(self, fname: str) -> Rows:
        p = self.dir / fname
        if not p.is_file():
            raise BuildError(f"{self.rel}/{fname} is missing")
        self.used.add(fname)
        with open(p, newline="") as f:
            return Rows(self, fname, list(csv.DictReader(f)))

    def json(self, fname: str):
        p = self.dir / fname
        if not p.is_file():
            raise BuildError(f"{self.rel}/{fname} is missing")
        self.used.add(fname)
        return json.loads(p.read_text())

    def jnum(self, fname: str, path: str, value, digits: int = 3, rate: bool = False) -> Num:
        """A number taken from a JSON file; `path` is the dotted location, kept as the source."""
        return Num(value, f"{self.rel}/{fname} {path}", self.rel, digits, rate)

    def text(self, fname: str) -> str:
        p = self.dir / fname
        if not p.is_file():
            raise BuildError(f"{self.rel}/{fname} is missing")
        self.used.add(fname)
        return p.read_text()


# ------------------------------------------------------------------------------------------------------------------- LaTeX
_ESC = {"&": r"\&", "%": r"\%", "$": r"\$", "#": r"\#", "_": r"\_", "{": r"\{", "}": r"\}", "~": r"\textasciitilde{}", "^": r"\^{}"}


def esc(s: str) -> str:
    return "".join(_ESC.get(c, c) for c in str(s))


class Table:
    """A booktabs table. `add_row` takes cells; a number must be a Num/CI/NA with a source, text a Lab."""

    def __init__(self, tid: str, caption: str, columns: list[str], align: str, reg: Registry, note: str = "", wide: bool = False):
        self.tid, self.caption, self.columns, self.align, self.reg, self.note, self.wide = tid, caption, columns, align, reg, note, wide
        self.rows: list = []
        self.cells = 0

    def rule(self) -> None:
        self.rows.append("midrule")

    def span(self, text: str) -> None:
        self.rows.append(("span", text))

    def add_row(self, key: str, cells: list, bold_row: bool = False) -> None:
        if len(cells) != len(self.columns):
            raise BuildError(f"{self.tid} row {key}: {len(cells)} cells for {len(self.columns)} columns")
        out = []
        for j, c in enumerate(cells):
            cid = f"{self.tid}.r{len(self.rows)}.{key}.{j}"
            out.append(self._cell(cid, c, bold_row))
        self.rows.append(out)

    def _cell(self, cid: str, c, bold: bool) -> str:
        self.cells += 1
        b = (lambda s: r"\textbf{" + s + "}") if bold else (lambda s: s)
        if isinstance(c, Lab):
            return b(c.text if c.raw else esc(c.text))
        if isinstance(c, NA):
            if not c.src:
                raise BuildError(f"cell {cid}: 'not available' without a source")
            return r"\textit{" + esc(c.reason) + "}"
        if isinstance(c, Num):
            self.reg.add(cid, c)
            return b(c.text())
        if isinstance(c, CI):
            self.reg.add(cid, c.value); self.reg.add(cid + ".lo", c.lo); self.reg.add(cid + ".hi", c.hi)
            s = f"{c.value.text(c.digits)} [{c.lo.text(c.ci_digits)}, {c.hi.text(c.ci_digits)}]"
            return r"\textbf{" + s + "}" if (c.bold or bold) else s
        raise BuildError(f"cell {cid} has no source: got {type(c).__name__} {c!r}")

    def latex(self) -> str:
        star = "table*" if self.wide else "table"
        o = [rf"\begin{{{star}}}[t]", r"\centering\small", rf"\caption{{{self.caption}}}", rf"\label{{tab:{self.tid.lower()}}}",
             (r"\resizebox{\linewidth}{!}{%" if self.wide else ""), rf"\begin{{tabular}}{{{self.align}}}", r"\toprule", " & ".join(r"\textbf{" + (c if "$" in c or "\\%" in c else esc(c)) + "}" for c in self.columns) + r" \\", r"\midrule"]
        k = len(self.columns)
        for r in self.rows:
            if r == "midrule":
                o.append(r"\midrule")
            elif isinstance(r, tuple):
                o.append(rf"\multicolumn{{{k}}}{{l}}{{\textit{{{esc(r[1])}}}}} \\")
            else:
                o.append(" & ".join(r) + r" \\")
        o += [r"\bottomrule", r"\end{tabular}" + ("}" if self.wide else ""), r"\par\smallskip", r"{\footnotesize\raggedright " + self.note + r"\par}", rf"\end{{{star}}}"]
        return "\n".join(o) + "\n"


def sig_map(rows: list, key: str) -> bool:
    return any(r.data.get("significant") == "True" for r in rows)


# ------------------------------------------------------------------------------------------- derived numbers and text numbers
def derived(value: float, how: str, run: str, digits: int = 3, rate: bool = False) -> Num:
    """A number computed in the build from sourced numbers; `how` names the inputs so the source stays checkable."""
    return Num(value, f"derived in build: {how}", run, digits, rate)


def use(reg: Registry, key: str, n: Num, digits: int | None = None) -> str:
    """Register a number that is quoted in running text and return its printed form."""
    reg.add(key, n)
    return n.text(digits)


class Doc:
    """A repository document quoted by the findings (registered like a run, under the key "doc:<path>")."""

    def __init__(self, rel: str, reg: dict):
        if "doc:" + rel not in reg:
            raise BuildError(f"{rel} is not a registered document")
        self.rel, self.key, self.path = rel, "doc:" + rel, REPO / rel
        self.lines = self.path.read_text().splitlines()

    def num(self, line_start: str, col: int, digits: int = 2, rate: bool = False) -> Num:
        """The `col`-th cell (0-based, after the row label) of the first markdown table row that starts with `line_start`."""
        for i, ln in enumerate(self.lines, 1):
            if ln.startswith(line_start):
                cells = [c.strip() for c in ln.strip("|").split("|")]
                return Num(float(cells[col]), f"{self.rel} line {i} cell {col}", self.key, digits, rate)
        raise BuildError(f"{self.rel}: no line starting with {line_start!r}")

    def line(self, needle: str) -> int:
        for i, ln in enumerate(self.lines, 1):
            if needle in ln:
                return i
        raise BuildError(f"{self.rel}: {needle!r} not found")

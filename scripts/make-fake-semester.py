#!/usr/bin/env python
"""Generate a fake semester: three realistic courses (Swedish and English) as real files, for
end-to-end tests of the study app at the scale of a real term.

    C:\\Python311\\python.exe -I scripts\\make-fake-semester.py

Content: scripts/semester/{reglerteknik,machine_learning,statistics}.py, each a DOCS list
(file, kind, title, content). All fictional, original teaching text. Rendered with the
same writers as the sample library (PyMuPDF for PDF, plain OOXML for PPTX and DOCX).
Writes tests/fixtures/semester/<course>/..., one folder per course.
"""
import importlib.util
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
OUT = os.path.join(ROOT, "tests", "fixtures", "semester")
# C01 extras live beside the semester, not in it: tests/semester.test.ts imports every file under OUT.
OUT_EXTRA = os.path.join(ROOT, "tests", "fixtures", "semester-extra")


def load(path, name):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


lib = load(os.path.join(HERE, "make-sample-library.py"), "sample_library")
COURSES = [
    ("Reglerteknik", "reglerteknik"),
    ("Machine Learning", "machine_learning"),
    ("Probability and Statistics", "statistics"),
]


def render(doc, folder):
    path = os.path.join(folder, doc["file"])
    kind, content, title = doc["kind"], doc["content"], doc["title"]
    if kind == "notes_pdf":
        lib.story_pdf(content, path, title=title, footer=title)
    elif kind == "slides_pdf":
        lib.slides_pdf(content, path, title, title)
    elif kind == "pptx":
        lib.make_pptx(path, content)
    elif kind == "docx":
        lib.make_docx(path, content)
    elif kind == "html":
        with open(path, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(content)
    elif kind == "md":
        with open(path, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(content)
    else:
        raise ValueError(f"{doc['file']}: unknown kind {kind}")
    return path


def main():
    """No argument: every course's lecture material. `--extra`: only the C01 extras (old exams, Canvas page, lab
    instruction) for Reglerteknik into tests/fixtures/semester-extra, so the rest of the fixture is left untouched."""
    total = 0
    extra = "--extra" in sys.argv
    for course, module in COURSES:
        if extra and module != "reglerteknik":
            continue
        src = os.path.join(HERE, "semester", f"{module}_extra.py" if extra else f"{module}.py")
        docs = load(src, module).EXTRA_DOCS if extra else load(src, module).DOCS
        folder = os.path.join(OUT_EXTRA if extra else OUT, course)
        os.makedirs(folder, exist_ok=True)
        for d in docs:
            p = render(d, folder)
            total += 1
            print(f"{os.path.getsize(p):>8}  {course} / {os.path.basename(p)}")
    print(total, "documents")


if __name__ == "__main__":
    sys.exit(main())

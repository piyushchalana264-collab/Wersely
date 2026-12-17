"""End-to-end API tests with generated sample files.

Run:  pip install httpx && python tests/test_api.py
Exits non-zero on any failure. Office tests are skipped (reported) when
LibreOffice is absent; OCR expects a clear 503 when its engine is absent.
"""
import io
import os
import random
import shutil
import sys
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "backend"))
os.environ.setdefault("RATE_LIMIT_PER_MINUTE", "10000")

import fitz
from fastapi.testclient import TestClient
from PIL import Image

from app.main import app

client = TestClient(app)
PASS, FAIL, SKIP = [], [], []


def check(name, cond, detail=""):
    (PASS if cond else FAIL).append(name)
    print(f"{'PASS' if cond else 'FAIL'}  {name}  {detail}")


def make_pdf(pages_text, image_bytes=None):
    doc = fitz.open()
    for text in pages_text:
        page = doc.new_page(width=595, height=842)
        page.insert_text((72, 100), text, fontsize=16)
        if image_bytes:
            page.insert_image(fitz.Rect(72, 140, 520, 500), stream=image_bytes)
    data = doc.tobytes()
    doc.close()
    return data


def noisy_jpeg(w=1800, h=1400):
    random.seed(7)
    img = Image.new("RGB", (w, h))
    img.putdata([(random.randint(0, 255), random.randint(0, 255), random.randint(0, 255))
                 for _ in range(w * h)])
    buf = io.BytesIO()
    img.save(buf, "JPEG", quality=95)
    return buf.getvalue()


def png_bytes():
    buf = io.BytesIO()
    Image.new("RGB", (300, 200), (109, 75, 216)).save(buf, "PNG")
    return buf.getvalue()


def post(path, files, data=None):
    return client.post(path, files=files, data=data or {})


def download(resp):
    assert resp.status_code == 200, resp.text
    body = resp.json()
    dl = client.get(body["download_url"])
    assert dl.status_code == 200, dl.text
    return body, dl.content


def pages_of(pdf_bytes):
    doc = fitz.open(stream=pdf_bytes, filetype="pdf")
    n, texts = doc.page_count, [p.get_text() for p in doc]
    doc.close()
    return n, texts


PDF_A = make_pdf(["Alpha page one SECRETWORD", "Alpha page two", "Alpha page three"])
PDF_B = make_pdf(["Beta page one", "Beta page two"])
BIG_PDF = make_pdf(["Photo page"], image_bytes=noisy_jpeg())
F = lambda name, data, mime="application/pdf": (name, io.BytesIO(data), mime)  # noqa: E731

# health
r = client.get("/api/health")
check("health", r.status_code == 200 and r.json()["ok"], str(r.json().get("engines")))

# merge
body, out = download(post("/api/tools/merge", [("files", F("a.pdf", PDF_A)), ("files", F("b.pdf", PDF_B))]))
n, _ = pages_of(out)
check("merge", n == 5 and body["meta"]["pages"] == 5, f"pages={n}")

# split by ranges + per page
body, out = download(post("/api/tools/split", [("file", F("a.pdf", PDF_A))], {"ranges": "1-2,3"}))
z = zipfile.ZipFile(io.BytesIO(out))
check("split ranges", len(z.namelist()) == 2 and pages_of(z.read(z.namelist()[0]))[0] == 2, str(z.namelist()))
body, out = download(post("/api/tools/split", [("file", F("a.pdf", PDF_A))]))
check("split per-page", len(zipfile.ZipFile(io.BytesIO(out)).namelist()) == 3)

# extract / remove / organize / rotate / page numbers
_, out = download(post("/api/tools/extract-pages", [("file", F("a.pdf", PDF_A))], {"pages": "1,3"}))
check("extract-pages", pages_of(out)[0] == 2)
_, out = download(post("/api/tools/remove-pages", [("file", F("a.pdf", PDF_A))], {"pages": "2"}))
n, texts = pages_of(out)
check("remove-pages", n == 2 and "two" not in " ".join(texts))
_, out = download(post("/api/tools/organize", [("file", F("a.pdf", PDF_A))], {"order": "3,1,2"}))
check("organize", "three" in pages_of(out)[1][0])
_, out = download(post("/api/tools/rotate", [("file", F("a.pdf", PDF_A))], {"angle": "90", "pages": "1"}))
doc = fitz.open(stream=out, filetype="pdf")
check("rotate", doc[0].rotation == 90 and doc[1].rotation == 0)
doc.close()
_, out = download(post("/api/tools/page-numbers", [("file", F("a.pdf", PDF_A))],
                       {"position": "bottom-center", "format": "Page {n} of {total}", "start": "1"}))
check("page-numbers", "Page 2 of 3" in pages_of(out)[1][1])

# compress all levels + batch
for level in ("low", "recommended", "extreme"):
    body, out = download(post("/api/tools/compress", [("files", F("big.pdf", BIG_PDF))], {"level": level}))
    n, texts = pages_of(out)
    check(f"compress {level}",
          n == 1 and "Photo page" in texts[0] and body["meta"]["compressed_size"] <= body["meta"]["original_size"],
          f"{body['meta']['original_size']}->{body['meta']['compressed_size']} ({body['meta']['saved_percent']}%)")
body, out = download(post("/api/tools/compress",
                          [("files", F("big.pdf", BIG_PDF)), ("files", F("a.pdf", PDF_A))],
                          {"level": "recommended"}))
check("compress batch zip", len(zipfile.ZipFile(io.BytesIO(out)).namelist()) == 2)

# images <-> pdf
jpg = noisy_jpeg(400, 300)
_, out = download(post("/api/tools/image-to-pdf",
                       [("files", F("x.jpg", jpg, "image/jpeg")), ("files", F("y.png", png_bytes(), "image/png"))],
                       {"page_size": "a4"}))
check("image-to-pdf (jpg+png)", pages_of(out)[0] == 2)
for fmt in ("jpg", "png"):
    body, out = download(post("/api/tools/pdf-to-images", [("file", F("a.pdf", PDF_A))],
                              {"format": fmt, "dpi": "72"}))
    z = zipfile.ZipFile(io.BytesIO(out))
    ok = len(z.namelist()) == 3 and z.read(z.namelist()[0])[:2] in (b"\xff\xd8", b"\x89P")
    check(f"pdf-to-{fmt}", ok, str(z.namelist()))

# edit tools
_, out = download(post("/api/tools/watermark", [("file", F("a.pdf", PDF_A))], {"text": "CONFIDENTIAL"}))
check("watermark", "CONFIDENTIAL" in pages_of(out)[1][0])
_, out = download(post("/api/tools/add-text", [("file", F("a.pdf", PDF_A))],
                       {"text": "Hello Wersely", "page": "1", "x": "72", "y": "200"}))
check("add-text", "Hello Wersely" in pages_of(out)[1][0])
_, out = download(post("/api/tools/add-image",
                       [("file", F("a.pdf", PDF_A)), ("image", F("sig.png", png_bytes(), "image/png"))],
                       {"page": "1"}))
doc = fitz.open(stream=out, filetype="pdf")
check("add-image", len(doc[0].get_images()) >= 1)
doc.close()
body, out = download(post("/api/tools/highlight", [("file", F("a.pdf", PDF_A))], {"term": "Alpha"}))
check("highlight", body["meta"]["highlights"] == 3)
_, out = download(post("/api/tools/background", [("file", F("a.pdf", PDF_A))], {"color": "#f5f1e8"}))
check("background", pages_of(out)[0] == 3)
_, out = download(post("/api/tools/crop", [("file", F("a.pdf", PDF_A))],
                       {"left": "36", "top": "36", "right": "36", "bottom": "36"}))
doc = fitz.open(stream=out, filetype="pdf")
check("crop", abs(doc[0].rect.width - (595 - 72)) < 1, str(doc[0].rect))
doc.close()

# metadata view/edit, info, validate
r = post("/api/tools/metadata", [("file", F("a.pdf", PDF_A))], {"action": "view"})
check("metadata view", r.status_code == 200 and "metadata" in r.json())
_, out = download(post("/api/tools/metadata", [("file", F("a.pdf", PDF_A))],
                       {"action": "edit", "title": "My Title", "author": "Alex"}))
doc = fitz.open(stream=out, filetype="pdf")
check("metadata edit", doc.metadata["title"] == "My Title" and doc.metadata["author"] == "Alex")
doc.close()
r = post("/api/tools/info", [("file", F("a.pdf", PDF_A))])
check("info", r.json()["pages"] == 3 and r.json()["size"] == len(PDF_A))
r = post("/api/tools/validate", [("file", F("a.pdf", PDF_A))])
check("validate", r.json()["valid_pdf"] and not r.json()["encrypted"])

# protect / unlock / wrong password
_, protected = download(post("/api/tools/protect", [("file", F("a.pdf", PDF_A))], {"password": "s3cret"}))
doc = fitz.open(stream=protected, filetype="pdf")
check("protect", doc.needs_pass and not doc.authenticate("wrong") and doc.authenticate("s3cret"))
doc.close()
r = post("/api/tools/unlock", [("file", F("p.pdf", protected))], {"password": "wrong"})
check("unlock wrong password -> 401", r.status_code == 401, r.text[:120])
_, unlocked = download(post("/api/tools/unlock", [("file", F("p.pdf", protected))], {"password": "s3cret"}))
doc = fitz.open(stream=unlocked, filetype="pdf")
check("unlock", not doc.needs_pass and doc.page_count == 3)
doc.close()

# redact / repair / compare
body, out = download(post("/api/tools/redact", [("file", F("a.pdf", PDF_A))], {"terms": "SECRETWORD"}))
check("redact", "SECRETWORD" not in " ".join(pages_of(out)[1]) and body["meta"]["redactions"] == 1)
_, out = download(post("/api/tools/repair", [("file", F("a.pdf", PDF_A))]))
check("repair", pages_of(out)[0] == 3)
r = post("/api/tools/compare", [("files", F("a.pdf", PDF_A)), ("files", F("b.pdf", PDF_B))])
check("compare", r.status_code == 200 and r.json()["pages"] == [3, 2] and not r.json()["identical_text"],
      f"similarity={r.json().get('similarity_percent')}%")
r = post("/api/tools/compare", [("files", F("a.pdf", PDF_A)), ("files", F("a2.pdf", PDF_A))])
check("compare identical", r.json()["identical_text"] is True)

# pdf -> office (text extraction)
for fmt, magic in (("docx", b"PK"), ("xlsx", b"PK"), ("pptx", b"PK")):
    body, out = download(post("/api/tools/pdf-to-office", [("file", F("a.pdf", PDF_A))], {"format": fmt}))
    check(f"pdf-to-{fmt} (text extraction)", out[:2] == magic and "text-based" in body["meta"]["conversion"])

# office -> pdf via LibreOffice
if shutil.which("soffice"):
    import docx
    import openpyxl
    from pptx import Presentation

    d = docx.Document(); d.add_paragraph("Word conversion works")
    buf = io.BytesIO(); d.save(buf)
    _, out = download(post("/api/tools/office-to-pdf",
                           [("file", F("t.docx", buf.getvalue(),
                                       "application/vnd.openxmlformats-officedocument.wordprocessingml.document"))]))
    check("word-to-pdf (LibreOffice)", "Word conversion works" in " ".join(pages_of(out)[1]))

    wb = openpyxl.Workbook(); wb.active["A1"] = "Excel works"
    buf = io.BytesIO(); wb.save(buf)
    _, out = download(post("/api/tools/office-to-pdf", [("file", F("t.xlsx", buf.getvalue()))]))
    check("excel-to-pdf (LibreOffice)", "Excel works" in " ".join(pages_of(out)[1]))

    prs = Presentation(); slide = prs.slides.add_slide(prs.slide_layouts[6])
    from pptx.util import Inches
    box = slide.shapes.add_textbox(Inches(1), Inches(1), Inches(4), Inches(1))
    box.text_frame.text = "Slides work"
    buf = io.BytesIO(); prs.save(buf)
    _, out = download(post("/api/tools/office-to-pdf", [("file", F("t.pptx", buf.getvalue()))]))
    check("powerpoint-to-pdf (LibreOffice)", "Slides work" in " ".join(pages_of(out)[1]))
else:
    r = post("/api/tools/office-to-pdf", [("file", F("t.docx", b"PK\x03\x04junk"))])
    check("office-to-pdf without engine -> 503", r.status_code == 503)
    SKIP.append("office-to-pdf real conversion (no soffice)")

# OCR: real run if engine present, else clear 503
if shutil.which("ocrmypdf") and shutil.which("tesseract"):
    body, out = download(post("/api/tools/ocr", [("file", F("a.pdf", PDF_A))], {"language": "eng"}))
    check("ocr (OCRmyPDF)", pages_of(out)[0] == 3)
else:
    r = post("/api/tools/ocr", [("file", F("a.pdf", PDF_A))], {"language": "eng"})
    check("ocr without engine -> clear 503", r.status_code == 503 and "not installed" in r.json()["detail"])
    SKIP.append("ocr real run (ocrmypdf/tesseract absent here)")

# invalid inputs
r = post("/api/tools/merge", [("files", F("fake.pdf", b"not a pdf at all")), ("files", F("b.pdf", PDF_B))])
check("invalid pdf rejected", r.status_code == 400, r.text[:120])
r = post("/api/tools/info", [("file", F("evil.exe", b"MZ1234"))])
check("wrong extension rejected", r.status_code == 415)
r = post("/api/tools/extract-pages", [("file", F("a.pdf", PDF_A))], {"pages": "99"})
check("page out of range rejected", r.status_code == 400)
r = post("/api/tools/merge", [("files", F("../../etc/passwd.pdf", PDF_A)), ("files", F("b.pdf", PDF_B))])
check("path traversal filename neutralised", r.status_code == 200)

# one-time download token
body, _ = download(post("/api/tools/repair", [("file", F("a.pdf", PDF_A))]))
r = client.get(body["download_url"])
check("download token is one-time", r.status_code == 404)


# SEO (basic, invisible: sitemap/robots/tool meta; no ad tracking)
r = client.get("/api/config/public")
check("no ad-tracking config endpoint", r.status_code == 404)
r = client.get("/")
check("no Google ad/analytics hosts in CSP",
      "googletagmanager" not in r.headers.get("content-security-policy", "")
      and "google-analytics" not in r.headers.get("content-security-policy", ""))
r = client.get("/robots.txt")
check("robots.txt", r.status_code == 200
      and "Sitemap:" in r.text and "Disallow: /api/" in r.text)
r = client.get("/sitemap.xml")
check("sitemap lists tool landings", r.status_code == 200
      and "/tools/merge" in r.text and "/tools/compress" in r.text)
r = client.get("/tools/merge")
check("tool landing meta", r.status_code == 200
      and "Merge PDF Online Free" in r.text
      and 'rel="canonical"' in r.text and "og:title" in r.text
      and "application/ld+json" in r.text)
r = client.get("/tools/nope")
check("unknown tool landing 404", r.status_code == 404)
r = client.get("/")
check("home landing", r.status_code == 200)



# AggregateRating schema: only from real reviews, never invented
from app import main as _main  # noqa: E402
_html = "<html><head><title>Wersely</title></head><body></body></html>"
_out = _main._inject_meta(_html, "Wersely", "desc", "https://x.example/",
                          aggregate=None)
check("schema: no AggregateRating without real reviews",
      "aggregateRating" not in _out and "WebApplication" in _out)
_out = _main._inject_meta(
    _html, "Wersely", "desc", "https://x.example/",
    aggregate={"ratingValue": 4.5, "reviewCount": 2,
               "bestRating": 5, "worstRating": 1})
check("schema: AggregateRating from real reviews",
      '"aggregateRating"' in _out and '"ratingValue": 4.5' in _out
      and '"reviewCount": 2' in _out and '"name": "Wersely"' in _out)

print(f"\n{len(PASS)} passed, {len(FAIL)} failed, skipped: {SKIP or 'none'}")
if FAIL:
    print("FAILED:", FAIL)
    sys.exit(1)

"""Wersely PDF — privacy-first PDF processing API.

Design notes:
- PDF tools need no account and store no documents permanently.
  Optional social accounts/chat live in app/social.py (SQLite). Each job runs in a private
  temp directory; results are exposed via a one-time, expiring download
  token and deleted after download (or on expiry / failure).
- Office conversions use LibreOffice headless only when `soffice` exists;
  OCR uses OCRmyPDF/Tesseract only when present. Otherwise a clear 503 is
  returned — conversions are never faked.
- PDF -> Word/Excel/PowerPoint are honest text-based extractions
  (python-docx / openpyxl / python-pptx), not layout-perfect conversions.
"""
from __future__ import annotations

import difflib
import io
import os
import re
import secrets
import shutil
import subprocess
import tempfile
import threading
import time
import zipfile
from collections import defaultdict, deque
from pathlib import Path

import fitz  # PyMuPDF
from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from PIL import Image
from pypdf import PdfReader

from .social import reviews_aggregate
from .social import router as social_router

APP_NAME = "Wersely"
MAX_UPLOAD_MB = int(os.getenv("MAX_UPLOAD_MB", "25"))
MAX_UPLOAD = MAX_UPLOAD_MB * 1024 * 1024
DOWNLOAD_TTL = int(os.getenv("DOWNLOAD_TTL_SECONDS", "600"))
RATE_LIMIT = int(os.getenv("RATE_LIMIT_PER_MINUTE", "60"))
SUBPROCESS_TIMEOUT = int(os.getenv("SUBPROCESS_TIMEOUT_SECONDS", "90"))
STATIC_DIR = os.getenv("STATIC_DIR", "")  # built frontend, if present
# Google Ads / GA4 (owner-configured; empty = no tracking, no banner).
# Never hardcode real IDs in source — set them in the host env only.
GA4_ID = os.getenv("GA4_ID", "").strip()
# Razorpay public key id only (secret stays in social billing env).
RAZORPAY_KEY_ID = os.getenv("RAZORPAY_KEY_ID", "").strip()
GOOGLE_ADS_ID = os.getenv("GOOGLE_ADS_ID", "").strip()
SITE_URL = os.getenv("SITE_URL", "").strip().rstrip("/")

_DOCS = os.getenv("ENABLE_API_DOCS", "").lower() in ("1", "true", "yes")
app = FastAPI(title="Wersely PDF API", version="1.2.0",
              docs_url="/docs" if _DOCS else None,
              redoc_url=None, openapi_url="/openapi.json" if _DOCS else None)
app.include_router(social_router)
app.add_middleware(GZipMiddleware, minimum_size=1024)
# Same-origin by default (frontend is served by this app / Vite proxy in
# dev). Set CORS_ORIGINS=https://your-domain to allow a separate frontend.
_cors = [o.strip() for o in os.getenv("CORS_ORIGINS", "").split(",") if o.strip()]
if _cors:
    app.add_middleware(
        CORSMiddleware,
        allow_origins=_cors,
        allow_methods=["GET", "POST", "PATCH", "DELETE"],
        allow_headers=["Authorization", "Content-Type"],
    )


@app.middleware("http")
async def security_headers(request: Request, call_next):
    response = await call_next(request)
    h = response.headers
    h.setdefault("X-Content-Type-Options", "nosniff")
    h.setdefault("X-Frame-Options", "SAMEORIGIN")
    h.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    h.setdefault("Permissions-Policy",
                 "camera=(), microphone=(self), geolocation=(), "
                 "payment=(self)")
    h.setdefault("Cross-Origin-Opener-Policy", "same-origin")
    _ads = bool(GA4_ID or GOOGLE_ADS_ID)
    _rzp = bool(RAZORPAY_KEY_ID)
    h.setdefault(
        "Content-Security-Policy",
        "default-src 'self'; script-src 'self'"
        + (" https://www.googletagmanager.com" if _ads else "")
        + (" https://checkout.razorpay.com" if _rzp else "") + "; "
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
        "font-src 'self' https://fonts.gstatic.com data:; "
        "img-src 'self' data: blob:"
        + (" https://www.google-analytics.com"
           " https://www.googletagmanager.com" if _ads else "")
        + (" https://*.razorpay.com" if _rzp else "") + "; "
        "connect-src 'self'"
        + (" https://www.google-analytics.com"
           " https://region1.google-analytics.com"
           " https://www.googletagmanager.com" if _ads else "")
        + (" https://api.razorpay.com https://checkout.razorpay.com"
           if _rzp else "") + "; "
        "worker-src 'self' blob:; "
        + ("frame-src https://api.razorpay.com "
           "https://checkout.razorpay.com; " if _rzp else "")
        + "frame-ancestors 'self'; "
        "base-uri 'self'; form-action 'self'; object-src 'none'",
    )
    if request.url.path.startswith("/assets/"):
        # Vite fingerprinted assets: cache hard for landing speed.
        h.setdefault("Cache-Control", "public, max-age=31536000, immutable")
    if request.headers.get("x-forwarded-proto") == "https" \
            or request.url.scheme == "https":
        h.setdefault("Strict-Transport-Security",
                     "max-age=31536000; includeSubDomains")
    if request.url.path.startswith("/api/"):
        h.setdefault("Cache-Control", "no-store")
    return response

# ---------------------------------------------------------------- security
_hits: dict[str, deque] = defaultdict(deque)
_hits_lock = threading.Lock()


@app.middleware("http")
async def rate_limit(request: Request, call_next):
    # Social has its own auth + anti-spam burst limits (chat polling would
    # otherwise eat the PDF-tool budget); messages are unlimited per day.
    if request.url.path.startswith("/api/") and not request.url.path.startswith("/api/social"):
        ip = request.client.host if request.client else "unknown"
        now = time.time()
        with _hits_lock:
            q = _hits[ip]
            while q and q[0] < now - 60:
                q.popleft()
            if len(q) >= RATE_LIMIT:
                return JSONResponse(
                    {"detail": "Rate limit exceeded. Please wait a minute."},
                    status_code=429,
                )
            q.append(now)
    return await call_next(request)


@app.exception_handler(HTTPException)
async def http_error(_: Request, exc: HTTPException):
    return JSONResponse({"detail": exc.detail}, status_code=exc.status_code)


MAGIC = {
    ".pdf": [b"%PDF-"],
    ".jpg": [b"\xff\xd8\xff"],
    ".jpeg": [b"\xff\xd8\xff"],
    ".png": [b"\x89PNG\r\n\x1a\n"],
    ".docx": [b"PK\x03\x04"],
    ".xlsx": [b"PK\x03\x04"],
    ".pptx": [b"PK\x03\x04"],
    ".doc": [b"\xd0\xcf\x11\xe0", b"PK\x03\x04"],
    ".xls": [b"\xd0\xcf\x11\xe0", b"PK\x03\x04"],
    ".ppt": [b"\xd0\xcf\x11\xe0", b"PK\x03\x04"],
    ".odt": [b"PK\x03\x04"],
    ".ods": [b"PK\x03\x04"],
    ".odp": [b"PK\x03\x04"],
    ".txt": [],
}


def safe_name(name: str | None, fallback: str = "document") -> str:
    base = Path(name or fallback).name  # strips any path traversal
    base = re.sub(r"[^A-Za-z0-9._-]+", "_", base).strip("._") or fallback
    return base[:120]


async def save_upload(upload: UploadFile, dest_dir: Path, allowed: set[str]) -> Path:
    name = safe_name(upload.filename)
    ext = Path(name).suffix.lower()
    if ext not in allowed:
        raise HTTPException(415, f"Unsupported file type '{ext or name}'. Allowed: {', '.join(sorted(allowed))}")
    data = await upload.read()
    if len(data) == 0:
        raise HTTPException(400, f"'{name}' is empty.")
    if len(data) > MAX_UPLOAD:
        raise HTTPException(413, f"'{name}' exceeds the {MAX_UPLOAD_MB} MB limit.")
    magics = MAGIC.get(ext, [])
    if magics and not any(data.startswith(m) for m in magics):
        raise HTTPException(400, f"'{name}' does not look like a real {ext} file (signature check failed).")
    # unique name inside the job dir, never client-controlled path
    path = dest_dir / f"{secrets.token_hex(4)}-{name}"
    path.write_bytes(data)
    return path


# ------------------------------------------------------- one-time downloads
_downloads: dict[str, dict] = {}
_downloads_lock = threading.Lock()


def _cleanup_expired():
    now = time.time()
    with _downloads_lock:
        expired = [t for t, v in _downloads.items() if v["expires"] < now]
        for t in expired:
            shutil.rmtree(_downloads.pop(t)["dir"], ignore_errors=True)


def register_result(job_dir: Path, file_path: Path, meta: dict | None = None) -> JSONResponse:
    _cleanup_expired()
    token = secrets.token_urlsafe(32)
    with _downloads_lock:
        _downloads[token] = {
            "dir": str(job_dir),
            "path": str(file_path),
            "name": file_path.name,
            "expires": time.time() + DOWNLOAD_TTL,
        }
    return JSONResponse(
        {
            "ok": True,
            "filename": file_path.name,
            "size": file_path.stat().st_size,
            "download_url": f"/api/download/{token}",
            "expires_in_seconds": DOWNLOAD_TTL,
            "meta": meta or {},
        }
    )


@app.get("/api/download/{token}")
def download(token: str):
    _cleanup_expired()
    with _downloads_lock:
        entry = _downloads.pop(token, None)  # one-time: removed on first use
    if not entry or not Path(entry["path"]).exists():
        raise HTTPException(404, "Download link expired or already used. Please process the file again.")

    def cleanup():
        shutil.rmtree(entry["dir"], ignore_errors=True)

    from starlette.background import BackgroundTask

    return FileResponse(
        entry["path"],
        filename=entry["name"],
        media_type="application/octet-stream",
        background=BackgroundTask(cleanup),
    )


# ----------------------------------------------------------------- helpers
def job_dir() -> Path:
    return Path(tempfile.mkdtemp(prefix="wersely-job-"))


def open_pdf(path: Path, password: str = "") -> fitz.Document:
    try:
        doc = fitz.open(path)
    except Exception:
        raise HTTPException(400, "Could not open this PDF. It may be corrupt — try the Repair tool.")
    if doc.needs_pass:
        if not password or not doc.authenticate(password):
            doc.close()
            raise HTTPException(401, "This PDF is password-protected. Provide the correct password.")
    if doc.page_count == 0:
        doc.close()
        raise HTTPException(400, "This PDF has no pages.")
    return doc


def parse_pages(spec: str, total: int) -> list[int]:
    """'1,3-5' -> [0,2,3,4] (0-based, order preserved, de-duplicated)."""
    spec = (spec or "").strip()
    if not spec or spec.lower() == "all":
        return list(range(total))
    out: list[int] = []
    for part in spec.split(","):
        part = part.strip()
        if not part:
            continue
        m = re.fullmatch(r"(\d+)\s*-\s*(\d+)", part)
        if m:
            a, b = int(m.group(1)), int(m.group(2))
            step = 1 if b >= a else -1
            rng = range(a, b + step, step)
        elif part.isdigit():
            rng = [int(part)]
        else:
            raise HTTPException(400, f"Invalid page selection '{part}'. Use e.g. 1,3-5.")
        for p in rng:
            if p < 1 or p > total:
                raise HTTPException(400, f"Page {p} is out of range (document has {total} pages).")
            if (p - 1) not in out:
                out.append(p - 1)
    if not out:
        raise HTTPException(400, "No pages selected.")
    return out


def save_pdf(doc: fitz.Document, out: Path, **kw) -> Path:
    kw.setdefault("garbage", 3)
    kw.setdefault("deflate", True)
    doc.save(out, **kw)
    doc.close()
    return out


def stem(path: Path) -> str:
    # strip the random prefix added by save_upload
    name = path.name
    return re.sub(r"^[0-9a-f]{8}-", "", Path(name).stem)


async def one_pdf(file: UploadFile, d: Path) -> Path:
    return await save_upload(file, d, {".pdf"})


def guard(d: Path):
    """Context-free cleanup helper: call on failure paths."""
    shutil.rmtree(d, ignore_errors=True)


# ------------------------------------------------------------------- meta
@app.get("/api/health")
def health():
    return {
        "ok": True,
        "app": APP_NAME,
        "max_upload_mb": MAX_UPLOAD_MB,
        "engines": {
            "libreoffice": bool(shutil.which("soffice")),
            "ocr": bool(shutil.which("ocrmypdf") and shutil.which("tesseract")),
        },
        "social": {"enabled": True, "messages_per_day": "unlimited",
                   "voice_calls": True,
                   "billing_configured": bool(RAZORPAY_KEY_ID)},
    }


@app.post("/api/tools/info")
async def info(file: UploadFile = File(...), password: str = Form("")):
    d = job_dir()
    try:
        p = await one_pdf(file, d)
        doc = open_pdf(p, password)
        result = {
            "ok": True,
            "filename": safe_name(file.filename),
            "size": p.stat().st_size,
            "pages": doc.page_count,
            "encrypted": bool(doc.is_encrypted),
            "metadata": {k: v for k, v in doc.metadata.items() if v},
            "page_sizes": [
                {"page": i + 1, "width_pt": round(pg.rect.width, 1), "height_pt": round(pg.rect.height, 1)}
                for i, pg in enumerate(doc)
            ][:50],
        }
        doc.close()
        return result
    finally:
        guard(d)


@app.post("/api/tools/metadata")
async def metadata(
    file: UploadFile = File(...),
    action: str = Form("view"),
    title: str = Form(""),
    author: str = Form(""),
    subject: str = Form(""),
    keywords: str = Form(""),
    password: str = Form(""),
):
    d = job_dir()
    try:
        p = await one_pdf(file, d)
        doc = open_pdf(p, password)
        if action == "view":
            md = doc.metadata
            doc.close()
            guard(d)
            return {"ok": True, "metadata": md}
        current = doc.metadata
        doc.set_metadata(
            {
                "title": title or current.get("title", ""),
                "author": author or current.get("author", ""),
                "subject": subject or current.get("subject", ""),
                "keywords": keywords or current.get("keywords", ""),
                "creator": current.get("creator", ""),
                "producer": "Wersely",
            }
        )
        out = save_pdf(doc, d / f"{stem(p)}-metadata.pdf")
        return register_result(d, out)
    except HTTPException:
        guard(d)
        raise
    except Exception as e:
        guard(d)
        raise HTTPException(400, f"Metadata operation failed: {e}")


# -------------------------------------------------------------- organize
@app.post("/api/tools/merge")
async def merge(files: list[UploadFile] = File(...), password: str = Form("")):
    if len(files) < 2:
        raise HTTPException(400, "Upload at least two PDFs to merge.")
    d = job_dir()
    try:
        out_doc = fitz.open()
        total = 0
        for f in files:
            p = await one_pdf(f, d)
            src = open_pdf(p, password)
            out_doc.insert_pdf(src)
            total += src.page_count
            src.close()
        out = save_pdf(out_doc, d / "merged.pdf")
        return register_result(d, out, {"pages": total, "files": len(files)})
    except HTTPException:
        guard(d)
        raise


@app.post("/api/tools/split")
async def split(file: UploadFile = File(...), ranges: str = Form(""), password: str = Form("")):
    """ranges '1-2,3-4' -> zip with one PDF per range. Empty = one PDF per page."""
    d = job_dir()
    try:
        p = await one_pdf(file, d)
        doc = open_pdf(p, password)
        groups: list[list[int]] = []
        if ranges.strip():
            for part in ranges.split(","):
                if part.strip():
                    groups.append(parse_pages(part, doc.page_count))
        else:
            groups = [[i] for i in range(doc.page_count)]
        zip_path = d / f"{stem(p)}-split.zip"
        with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as z:
            for i, pages in enumerate(groups, 1):
                part_doc = fitz.open()
                for pg in pages:
                    part_doc.insert_pdf(doc, from_page=pg, to_page=pg)
                buf = part_doc.tobytes(garbage=3, deflate=True)
                part_doc.close()
                label = f"pages-{pages[0]+1}-{pages[-1]+1}" if len(pages) > 1 else f"page-{pages[0]+1}"
                z.writestr(f"{stem(p)}-{label}.pdf", buf)
        doc.close()
        return register_result(d, zip_path, {"parts": len(groups)})
    except HTTPException:
        guard(d)
        raise


@app.post("/api/tools/extract-pages")
async def extract_pages(file: UploadFile = File(...), pages: str = Form(...), password: str = Form("")):
    d = job_dir()
    try:
        p = await one_pdf(file, d)
        doc = open_pdf(p, password)
        sel = parse_pages(pages, doc.page_count)
        out_doc = fitz.open()
        for pg in sel:
            out_doc.insert_pdf(doc, from_page=pg, to_page=pg)
        doc.close()
        out = save_pdf(out_doc, d / f"{stem(p)}-extracted.pdf")
        return register_result(d, out, {"pages": len(sel)})
    except HTTPException:
        guard(d)
        raise


@app.post("/api/tools/remove-pages")
async def remove_pages(file: UploadFile = File(...), pages: str = Form(...), password: str = Form("")):
    d = job_dir()
    try:
        p = await one_pdf(file, d)
        doc = open_pdf(p, password)
        sel = set(parse_pages(pages, doc.page_count))
        if len(sel) >= doc.page_count:
            doc.close()
            raise HTTPException(400, "You cannot remove every page.")
        for pg in sorted(sel, reverse=True):
            doc.delete_page(pg)
        remaining = doc.page_count
        out = save_pdf(doc, d / f"{stem(p)}-trimmed.pdf")
        return register_result(d, out, {"pages": remaining})
    except HTTPException:
        guard(d)
        raise


@app.post("/api/tools/organize")
async def organize(file: UploadFile = File(...), order: str = Form(...), password: str = Form("")):
    """order '3,1,2' — new page order (may omit pages to drop them)."""
    d = job_dir()
    try:
        p = await one_pdf(file, d)
        doc = open_pdf(p, password)
        sel = parse_pages(order, doc.page_count)
        doc.select(sel)
        out = save_pdf(doc, d / f"{stem(p)}-organized.pdf")
        return register_result(d, out, {"pages": len(sel)})
    except HTTPException:
        guard(d)
        raise


@app.post("/api/tools/rotate")
async def rotate(
    file: UploadFile = File(...),
    angle: int = Form(90),
    pages: str = Form("all"),
    password: str = Form(""),
):
    if angle not in (90, 180, 270, -90):
        raise HTTPException(400, "Angle must be 90, 180 or 270 degrees.")
    d = job_dir()
    try:
        p = await one_pdf(file, d)
        doc = open_pdf(p, password)
        for pg in parse_pages(pages, doc.page_count):
            page = doc[pg]
            page.set_rotation((page.rotation + angle) % 360)
        out = save_pdf(doc, d / f"{stem(p)}-rotated.pdf")
        return register_result(d, out)
    except HTTPException:
        guard(d)
        raise


@app.post("/api/tools/page-numbers")
async def page_numbers(
    file: UploadFile = File(...),
    position: str = Form("bottom-center"),
    format: str = Form("{n}"),  # noqa: A002 - API field name
    start: int = Form(1),
    font_size: float = Form(11),
    password: str = Form(""),
):
    d = job_dir()
    try:
        p = await one_pdf(file, d)
        doc = open_pdf(p, password)
        for i, page in enumerate(doc):
            label = format.replace("{n}", str(start + i)).replace("{total}", str(doc.page_count))
            tw = fitz.get_text_length(label, fontsize=font_size)
            w, h, m = page.rect.width, page.rect.height, 36
            x = {"left": m, "center": (w - tw) / 2, "right": w - m - tw}
            horiz = position.split("-")[-1] if "-" in position else "center"
            y = m if position.startswith("top") else h - m
            page.insert_text((x.get(horiz, x["center"]), y), label, fontsize=font_size, color=(0.25, 0.25, 0.3))
        out = save_pdf(doc, d / f"{stem(p)}-numbered.pdf")
        return register_result(d, out, {"pages": doc.page_count if not doc.is_closed else None})
    except HTTPException:
        guard(d)
        raise


# -------------------------------------------------------------- compress
def recompress_images(doc: fitz.Document, max_dim: int, quality: int) -> int:
    """Downscale + JPEG-recompress embedded raster images in place.
    Returns how many images were replaced. Images with transparency
    (SMask) are left untouched to avoid visual corruption."""
    replaced = 0
    seen: set[int] = set()
    for page in doc:
        for img in page.get_images(full=True):
            xref, smask = img[0], img[1]
            if xref in seen or smask:
                continue
            seen.add(xref)
            try:
                info = doc.extract_image(xref)
                original_bytes = info["image"]
                with Image.open(io.BytesIO(original_bytes)) as im:
                    im = im.convert("RGB")
                    if max(im.size) > max_dim:
                        im.thumbnail((max_dim, max_dim), Image.LANCZOS)
                    buf = io.BytesIO()
                    im.save(buf, "JPEG", quality=quality, optimize=True)
                    data = buf.getvalue()
                    width, height = im.size
                if len(data) >= len(original_bytes):
                    continue
                doc.update_stream(xref, data, new=1, compress=0)
                doc.xref_set_key(xref, "Width", str(width))
                doc.xref_set_key(xref, "Height", str(height))
                doc.xref_set_key(xref, "ColorSpace", "/DeviceRGB")
                doc.xref_set_key(xref, "BitsPerComponent", "8")
                doc.xref_set_key(xref, "Filter", "/DCTDecode")
                doc.xref_set_key(xref, "DecodeParms", "null")
                replaced += 1
            except Exception:
                continue  # keep original image; structural compression still applies
    return replaced


@app.post("/api/tools/compress")
async def compress(
    files: list[UploadFile] = File(...),
    level: str = Form("recommended"),
    password: str = Form(""),
):
    """Levels: low (lossless tidy), recommended, extreme (image downscale).
    Batch: multiple files -> zip. Returns real original/compressed sizes."""
    if level not in ("low", "recommended", "extreme"):
        raise HTTPException(400, "Level must be low, recommended or extreme.")
    settings = {
        "low": dict(max_dim=2200, quality=85),
        "recommended": dict(max_dim=1600, quality=72),
        "extreme": dict(max_dim=1000, quality=45),
    }[level]
    d = job_dir()
    try:
        results = []
        for f in files:
            p = await one_pdf(f, d)
            original = p.stat().st_size
            doc = open_pdf(p, password)
            if level != "low":
                recompress_images(doc, settings["max_dim"], settings["quality"])
            out = d / f"{stem(p)}-compressed.pdf"
            doc.save(out, garbage=4, deflate=True, deflate_images=True, deflate_fonts=True, clean=True)
            doc.close()
            # Never hand back a bigger file than the user gave us.
            if out.stat().st_size >= original:
                shutil.copyfile(p, out)
            compressed = out.stat().st_size
            results.append(
                {
                    "path": out,
                    "original_size": original,
                    "compressed_size": compressed,
                    "saved_percent": round(100 * (1 - compressed / original), 1) if original else 0,
                }
            )
        if len(results) == 1:
            r = results[0]
            return register_result(
                d,
                r["path"],
                {
                    "level": level,
                    "original_size": r["original_size"],
                    "compressed_size": r["compressed_size"],
                    "saved_percent": r["saved_percent"],
                },
            )
        zip_path = d / "compressed-pdfs.zip"
        with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as z:
            for r in results:
                z.write(r["path"], r["path"].name)
        return register_result(
            d,
            zip_path,
            {
                "level": level,
                "files": [
                    {k: v for k, v in r.items() if k != "path"} | {"filename": r["path"].name}
                    for r in results
                ],
                "original_size": sum(r["original_size"] for r in results),
                "compressed_size": sum(r["compressed_size"] for r in results),
            },
        )
    except HTTPException:
        guard(d)
        raise


# --------------------------------------------------------------- convert
@app.post("/api/tools/image-to-pdf")
async def image_to_pdf(files: list[UploadFile] = File(...), page_size: str = Form("fit")):
    d = job_dir()
    try:
        doc = fitz.open()
        for f in files:
            p = await save_upload(f, d, {".jpg", ".jpeg", ".png"})
            with Image.open(p) as im:
                im.verify()
            pix = fitz.Pixmap(str(p))
            if page_size == "a4":
                page = doc.new_page(width=595, height=842)
                rect = fitz.Rect(36, 36, 559, 806)
                # keep aspect ratio inside the margin box
                scale = min(rect.width / pix.width, rect.height / pix.height)
                w, h = pix.width * scale, pix.height * scale
                x, y = (595 - w) / 2, (842 - h) / 2
                page.insert_image(fitz.Rect(x, y, x + w, y + h), filename=str(p))
            else:
                page = doc.new_page(width=pix.width, height=pix.height)
                page.insert_image(page.rect, filename=str(p))
        out = save_pdf(doc, d / "images.pdf")
        return register_result(d, out, {"pages": len(files)})
    except HTTPException:
        guard(d)
        raise
    except Exception as e:
        guard(d)
        raise HTTPException(400, f"Could not convert image: {e}")


@app.post("/api/tools/pdf-to-images")
async def pdf_to_images(
    file: UploadFile = File(...),
    format: str = Form("jpg"),  # noqa: A002
    dpi: int = Form(150),
    pages: str = Form("all"),
    password: str = Form(""),
):
    if format not in ("jpg", "png"):
        raise HTTPException(400, "Format must be jpg or png.")
    dpi = max(36, min(dpi, 400))
    d = job_dir()
    try:
        p = await one_pdf(file, d)
        doc = open_pdf(p, password)
        sel = parse_pages(pages, doc.page_count)
        zip_path = d / f"{stem(p)}-images.zip"
        with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as z:
            for pg in sel:
                pix = doc[pg].get_pixmap(dpi=dpi)
                if format == "png":
                    data = pix.tobytes("png")
                else:
                    img = Image.frombytes("RGB", (pix.width, pix.height), pix.samples)
                    buf = io.BytesIO()
                    img.save(buf, "JPEG", quality=88)
                    data = buf.getvalue()
                z.writestr(f"{stem(p)}-page-{pg+1}.{format}", data)
        doc.close()
        return register_result(d, zip_path, {"images": len(sel), "format": format, "dpi": dpi})
    except HTTPException:
        guard(d)
        raise


def require_soffice():
    if not shutil.which("soffice"):
        raise HTTPException(
            503,
            "Office conversion engine (LibreOffice) is not installed on this server. "
            "Deploy with the provided Docker image to enable Word/Excel/PowerPoint conversion.",
        )


@app.post("/api/tools/office-to-pdf")
async def office_to_pdf(file: UploadFile = File(...)):
    require_soffice()
    d = job_dir()
    try:
        p = await save_upload(file, d, {".docx", ".doc", ".xlsx", ".xls", ".pptx", ".ppt", ".odt", ".ods", ".odp", ".txt"})
        profile = d / "lo-profile"
        proc = subprocess.run(
            [
                "soffice", "--headless", "--norestore",
                f"-env:UserInstallation=file://{profile}",
                "--convert-to", "pdf", "--outdir", str(d), str(p),
            ],
            capture_output=True, text=True, timeout=SUBPROCESS_TIMEOUT,
        )
        produced = d / f"{p.stem}.pdf"
        if proc.returncode != 0 or not produced.exists():
            raise HTTPException(400, "LibreOffice could not convert this document. Check the file is valid.")
        out = d / f"{stem(p)}.pdf"
        produced.rename(out)
        return register_result(d, out, {"engine": "LibreOffice"})
    except subprocess.TimeoutExpired:
        guard(d)
        raise HTTPException(504, "Conversion timed out.")
    except HTTPException:
        guard(d)
        raise


@app.post("/api/tools/pdf-to-office")
async def pdf_to_office(
    file: UploadFile = File(...),
    format: str = Form("docx"),  # noqa: A002
    password: str = Form(""),
):
    """Honest text-based extraction. Layout, tables-as-tables and styling are
    NOT reproduced — the UI labels this clearly."""
    if format not in ("docx", "xlsx", "pptx"):
        raise HTTPException(400, "Format must be docx, xlsx or pptx.")
    d = job_dir()
    try:
        p = await one_pdf(file, d)
        doc = open_pdf(p, password)
        page_texts = [pg.get_text("text").strip() for pg in doc]
        doc.close()
        if not any(page_texts):
            raise HTTPException(
                400,
                "No extractable text found (this may be a scanned PDF). Run OCR first, then convert.",
            )
        out = d / f"{stem(p)}.{format}"
        if format == "docx":
            import docx

            document = docx.Document()
            for i, text in enumerate(page_texts):
                for para in text.split("\n"):
                    if para.strip():
                        document.add_paragraph(para)
                if i < len(page_texts) - 1:
                    document.add_page_break()
            document.save(out)
        elif format == "xlsx":
            import openpyxl

            wb = openpyxl.Workbook()
            ws = wb.active
            ws.title = "Extracted text"
            row = 1
            for i, text in enumerate(page_texts, 1):
                ws.cell(row=row, column=1, value=f"Page {i}")
                row += 1
                for line in text.split("\n"):
                    if line.strip():
                        # split simple whitespace-separated columns
                        for col, cell in enumerate(re.split(r"\s{2,}|\t", line.strip()), 1):
                            ws.cell(row=row, column=col, value=cell)
                        row += 1
            wb.save(out)
        else:
            from pptx import Presentation
            from pptx.util import Inches

            prs = Presentation()
            blank = prs.slide_layouts[6]
            for i, text in enumerate(page_texts, 1):
                slide = prs.slides.add_slide(blank)
                box = slide.shapes.add_textbox(Inches(0.6), Inches(0.5), Inches(8.8), Inches(6.5))
                tf = box.text_frame
                tf.word_wrap = True
                tf.text = f"Page {i}"
                for line in text.split("\n"):
                    if line.strip():
                        para = tf.add_paragraph()
                        para.text = line.strip()
            prs.save(out)
        return register_result(
            d, out, {"conversion": "text-based extraction (layout not preserved)", "pages": len(page_texts)}
        )
    except HTTPException:
        guard(d)
        raise
    except ImportError:
        guard(d)
        raise HTTPException(503, "Office export library is not installed on this server.")


# ------------------------------------------------------------------ edit
def hex_color(value: str, default=(0.1, 0.1, 0.15)) -> tuple:
    m = re.fullmatch(r"#?([0-9a-fA-F]{6})", (value or "").strip())
    if not m:
        return default
    h = m.group(1)
    return tuple(int(h[i : i + 2], 16) / 255 for i in (0, 2, 4))


@app.post("/api/tools/watermark")
async def watermark(
    file: UploadFile = File(...),
    text: str = Form(...),
    opacity: float = Form(0.18),
    font_size: float = Form(48),
    angle: int = Form(45),
    color: str = Form("#666677"),
    password: str = Form(""),
):
    d = job_dir()
    try:
        p = await one_pdf(file, d)
        doc = open_pdf(p, password)
        for page in doc:
            tw = fitz.get_text_length(text, fontsize=font_size)
            point = fitz.Point((page.rect.width - tw) / 2, page.rect.height / 2)
            page.insert_text(
                point, text, fontsize=font_size, color=hex_color(color),
                fill_opacity=max(0.03, min(opacity, 1.0)),
                morph=(fitz.Point(page.rect.width / 2, page.rect.height / 2),
                       fitz.Matrix(angle)),
            )
        out = save_pdf(doc, d / f"{stem(p)}-watermarked.pdf")
        return register_result(d, out)
    except HTTPException:
        guard(d)
        raise


@app.post("/api/tools/add-text")
async def add_text(
    file: UploadFile = File(...),
    text: str = Form(...),
    page: int = Form(1),
    x: float = Form(72),
    y: float = Form(72),
    font_size: float = Form(14),
    color: str = Form("#111827"),
    password: str = Form(""),
):
    d = job_dir()
    try:
        p = await one_pdf(file, d)
        doc = open_pdf(p, password)
        sel = parse_pages(str(page), doc.page_count)
        for line_no, line in enumerate(text.split("\n")):
            doc[sel[0]].insert_text(
                (x, y + line_no * font_size * 1.4), line,
                fontsize=font_size, color=hex_color(color),
            )
        out = save_pdf(doc, d / f"{stem(p)}-edited.pdf")
        return register_result(d, out)
    except HTTPException:
        guard(d)
        raise


@app.post("/api/tools/add-image")
async def add_image(
    file: UploadFile = File(...),
    image: UploadFile = File(...),
    page: int = Form(1),
    x: float = Form(72),
    y: float = Form(72),
    width: float = Form(200),
    password: str = Form(""),
):
    d = job_dir()
    try:
        p = await one_pdf(file, d)
        img = await save_upload(image, d, {".jpg", ".jpeg", ".png"})
        doc = open_pdf(p, password)
        sel = parse_pages(str(page), doc.page_count)
        pix = fitz.Pixmap(str(img))
        height = width * pix.height / max(pix.width, 1)
        doc[sel[0]].insert_image(fitz.Rect(x, y, x + width, y + height), filename=str(img))
        out = save_pdf(doc, d / f"{stem(p)}-with-image.pdf")
        return register_result(d, out)
    except HTTPException:
        guard(d)
        raise


@app.post("/api/tools/highlight")
async def highlight(
    file: UploadFile = File(...),
    term: str = Form(...),
    password: str = Form(""),
):
    d = job_dir()
    try:
        p = await one_pdf(file, d)
        doc = open_pdf(p, password)
        hits = 0
        for page in doc:
            for rect in page.search_for(term):
                annot = page.add_highlight_annot(rect)
                annot.set_colors(stroke=(1, 0.85, 0.2))
                annot.update()
                hits += 1
        if hits == 0:
            doc.close()
            raise HTTPException(400, f"'{term}' was not found in this PDF.")
        out = save_pdf(doc, d / f"{stem(p)}-highlighted.pdf")
        return register_result(d, out, {"highlights": hits})
    except HTTPException:
        guard(d)
        raise


@app.post("/api/tools/background")
async def background(
    file: UploadFile = File(...),
    color: str = Form("#f5f1e8"),
    password: str = Form(""),
):
    d = job_dir()
    try:
        p = await one_pdf(file, d)
        doc = open_pdf(p, password)
        for page in doc:
            shape = page.new_shape()
            shape.draw_rect(page.rect)
            shape.finish(color=None, fill=hex_color(color, (0.96, 0.95, 0.91)))
            shape.commit(overlay=False)
        out = save_pdf(doc, d / f"{stem(p)}-background.pdf")
        return register_result(d, out)
    except HTTPException:
        guard(d)
        raise


@app.post("/api/tools/crop")
async def crop(
    file: UploadFile = File(...),
    left: float = Form(0),
    top: float = Form(0),
    right: float = Form(0),
    bottom: float = Form(0),
    pages: str = Form("all"),
    password: str = Form(""),
):
    """Margins to trim, in points (72 pt = 1 inch)."""
    d = job_dir()
    try:
        p = await one_pdf(file, d)
        doc = open_pdf(p, password)
        for pg in parse_pages(pages, doc.page_count):
            page = doc[pg]
            r = page.rect
            new = fitz.Rect(r.x0 + left, r.y0 + top, r.x1 - right, r.y1 - bottom)
            if new.width < 36 or new.height < 36:
                doc.close()
                raise HTTPException(400, "Crop margins are too large for this page size.")
            page.set_cropbox(new)
        out = save_pdf(doc, d / f"{stem(p)}-cropped.pdf")
        return register_result(d, out)
    except HTTPException:
        guard(d)
        raise


# -------------------------------------------------------------- security
@app.post("/api/tools/protect")
async def protect(file: UploadFile = File(...), password: str = Form(...)):
    if len(password) < 4:
        raise HTTPException(400, "Password must be at least 4 characters.")
    d = job_dir()
    try:
        p = await one_pdf(file, d)
        doc = open_pdf(p)
        out = d / f"{stem(p)}-protected.pdf"
        doc.save(
            out,
            encryption=fitz.PDF_ENCRYPT_AES_256,
            owner_pw=password,
            user_pw=password,
            garbage=3,
            deflate=True,
        )
        doc.close()
        return register_result(d, out, {"encryption": "AES-256"})
    except HTTPException:
        guard(d)
        raise


@app.post("/api/tools/unlock")
async def unlock(file: UploadFile = File(...), password: str = Form(...)):
    d = job_dir()
    try:
        p = await one_pdf(file, d)
        doc = open_pdf(p, password)  # 401 if password is wrong
        out = d / f"{stem(p)}-unlocked.pdf"
        doc.save(out, encryption=fitz.PDF_ENCRYPT_NONE, garbage=3, deflate=True)
        doc.close()
        return register_result(d, out)
    except HTTPException:
        guard(d)
        raise


@app.post("/api/tools/redact")
async def redact(file: UploadFile = File(...), terms: str = Form(...), password: str = Form("")):
    """Permanently removes every occurrence of the given terms (comma-separated)."""
    term_list = [t.strip() for t in terms.split(",") if t.strip()]
    if not term_list:
        raise HTTPException(400, "Enter at least one term to redact.")
    d = job_dir()
    try:
        p = await one_pdf(file, d)
        doc = open_pdf(p, password)
        hits = 0
        for page in doc:
            for term in term_list:
                for rect in page.search_for(term):
                    page.add_redact_annot(rect, fill=(0, 0, 0))
                    hits += 1
            page.apply_redactions()
        if hits == 0:
            doc.close()
            raise HTTPException(400, "None of those terms were found in this PDF.")
        out = save_pdf(doc, d / f"{stem(p)}-redacted.pdf")
        return register_result(d, out, {"redactions": hits})
    except HTTPException:
        guard(d)
        raise


# ----------------------------------------------------------------- more
@app.post("/api/tools/repair")
async def repair(file: UploadFile = File(...), password: str = Form("")):
    d = job_dir()
    try:
        p = await one_pdf(file, d)
        try:
            doc = fitz.open(p)
            if doc.needs_pass and not doc.authenticate(password):
                doc.close()
                raise HTTPException(401, "This PDF is password-protected. Provide the correct password.")
            pages = doc.page_count
            out = d / f"{stem(p)}-repaired.pdf"
            doc.save(out, garbage=4, deflate=True, clean=True)
            doc.close()
        except HTTPException:
            raise
        except Exception:
            raise HTTPException(400, "This file is too damaged to repair automatically.")
        return register_result(d, out, {"pages": pages})
    except HTTPException:
        guard(d)
        raise


@app.post("/api/tools/compare")
async def compare(files: list[UploadFile] = File(...)):
    if len(files) != 2:
        raise HTTPException(400, "Upload exactly two PDFs to compare.")
    d = job_dir()
    try:
        texts, names = [], []
        for f in files:
            p = await one_pdf(f, d)
            doc = open_pdf(p)
            texts.append([pg.get_text("text") for pg in doc])
            names.append(safe_name(f.filename))
            doc.close()
        a = "\n".join(texts[0]).splitlines()
        b = "\n".join(texts[1]).splitlines()
        diff = list(difflib.unified_diff(a, b, lineterm="", n=1))
        added = [ln[1:] for ln in diff if ln.startswith("+") and not ln.startswith("+++")]
        removed = [ln[1:] for ln in diff if ln.startswith("-") and not ln.startswith("---")]
        return {
            "ok": True,
            "files": names,
            "pages": [len(texts[0]), len(texts[1])],
            "identical_text": a == b,
            "similarity_percent": round(100 * difflib.SequenceMatcher(None, a, b).ratio(), 1),
            "lines_added": len(added),
            "lines_removed": len(removed),
            "added_sample": [s for s in added if s.strip()][:20],
            "removed_sample": [s for s in removed if s.strip()][:20],
        }
    finally:
        guard(d)


@app.post("/api/tools/ocr")
async def ocr(file: UploadFile = File(...), language: str = Form("eng")):
    if not (shutil.which("ocrmypdf") and shutil.which("tesseract")):
        raise HTTPException(
            503,
            "OCR engine (OCRmyPDF + Tesseract) is not installed on this server. "
            "Deploy with the provided Docker image (it includes Tesseract) and install "
            "ocrmypdf to enable OCR.",
        )
    if not re.fullmatch(r"[a-z]{3}(\+[a-z]{3})*", language):
        raise HTTPException(400, "Invalid OCR language code (e.g. eng, hin, eng+hin).")
    d = job_dir()
    try:
        p = await one_pdf(file, d)
        out = d / f"{stem(p)}-ocr.pdf"
        proc = subprocess.run(
            ["ocrmypdf", "-l", language, "--skip-text", str(p), str(out)],
            capture_output=True, text=True, timeout=max(SUBPROCESS_TIMEOUT, 180),
        )
        if proc.returncode != 0 or not out.exists():
            raise HTTPException(400, "OCR failed for this document.")
        return register_result(d, out, {"engine": "OCRmyPDF/Tesseract", "language": language})
    except subprocess.TimeoutExpired:
        guard(d)
        raise HTTPException(504, "OCR timed out.")
    except HTTPException:
        guard(d)
        raise


@app.post("/api/tools/validate")
async def validate(file: UploadFile = File(...), password: str = Form("")):
    """Security/structure check: encryption, permissions, signature fields."""
    d = job_dir()
    try:
        p = await one_pdf(file, d)
        reader = PdfReader(str(p))
        encrypted = reader.is_encrypted
        if encrypted and password:
            if reader.decrypt(password) == 0:
                raise HTTPException(401, "Incorrect password.")
        perms = None
        try:
            perms = str(reader.user_access_permissions) if encrypted else "not encrypted"
        except Exception:
            perms = "unknown"
        return {
            "ok": True,
            "valid_pdf": True,
            "pages": len(reader.pages) if not encrypted or password else None,
            "encrypted": encrypted,
            "permissions": perms,
            "metadata": {k.lstrip("/"): str(v) for k, v in (reader.metadata or {}).items()},
        }
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(400, f"Not a valid PDF: {e}")
    finally:
        guard(d)



# ------------------------------------------------- SEO / Google Ads
# Per-tool landing URLs (/tools/<id>) serve the SPA with server-injected
# title/description/OG/canonical/JSON-LD so ads + crawlers see real
# per-tool meta (the app itself is hash-routed). sitemap.xml + robots
# .txt are generated; canonical base = SITE_URL env or request origin.
TOOL_SEO = {
    'merge': ('Merge PDF', 'Combine several PDFs into one — drag files into your order, 1 merges first.'),
    'split': ('Split PDF', 'Split into one PDF per page, or by page ranges (ZIP).'),
    'organize': ('Organize PDF', 'Reorder pages — or drop pages by leaving them out.'),
    'remove-pages': ('Remove Pages', 'Delete the pages you select.'),
    'extract-pages': ('Extract Pages', 'Create a new PDF from selected pages.'),
    'rotate': ('Rotate PDF', 'Rotate all pages or just the ones you choose.'),
    'page-numbers': ('Add Page Numbers', 'Number pages with your position and format.'),
    'compress': ('Compress PDF', 'Shrink PDFs at three levels. Batch supported; real before/after sizes shown.'),
    'repair': ('Repair PDF', 'Rebuild a damaged PDF structure so it opens cleanly.'),
    'jpg-to-pdf': ('JPG to PDF', 'Turn JPG images into a PDF — drag to set page order.'),
    'png-to-pdf': ('PNG to PDF', 'Turn PNG images into a PDF — drag to set page order.'),
    'pdf-to-jpg': ('PDF to JPG', 'Render pages as JPG images (ZIP).'),
    'pdf-to-png': ('PDF to PNG', 'Render pages as crisp PNG images (ZIP).'),
    'word-to-pdf': ('Word to PDF', 'Convert .docx/.doc to PDF via LibreOffice.'),
    'excel-to-pdf': ('Excel to PDF', 'Convert .xlsx/.xls to PDF via LibreOffice.'),
    'powerpoint-to-pdf': ('PowerPoint to PDF', 'Convert .pptx/.ppt to PDF via LibreOffice.'),
    'pdf-to-word': ('PDF to Word', 'Extract text into an editable .docx.'),
    'pdf-to-excel': ('PDF to Excel', 'Extract text lines into an .xlsx sheet.'),
    'pdf-to-powerpoint': ('PDF to PowerPoint', 'One slide per page with extracted text.'),
    'add-text': ('Add Text', 'Place text on a page at an exact position.'),
    'add-image': ('Add Image / Signature', 'Stamp an image or signature onto a page.'),
    'highlight': ('Highlight Text', 'Highlight every occurrence of a word or phrase.'),
    'watermark': ('Add Watermark', 'A diagonal watermark across every page.'),
    'background': ('Page Background', 'Add a solid background colour behind every page.'),
    'crop': ('Crop PDF', 'Trim margins from pages (points; 72 = 1 inch).'),
    'protect': ('Protect PDF', 'Encrypt with AES-256 and a password.'),
    'unlock': ('Unlock PDF', 'Remove password protection you own.'),
    'redact': ('Redact PDF', 'Permanently remove sensitive words — not just cover them.'),
    'validate': ('Check PDF Security', 'Inspect encryption, permissions and structure.'),
    'ocr': ('OCR PDF', 'Make scanned PDFs searchable with OCRmyPDF/Tesseract.'),
    'compare': ('Compare PDFs', 'See what text changed between two PDFs.'),
    'metadata': ('PDF Metadata', 'View or edit title, author, subject and keywords.'),
    'info': ('PDF Information', 'Pages, size, dimensions and document details.'),
}


def _site_base(request: Request) -> str:
    if SITE_URL:
        return SITE_URL
    proto = request.headers.get("x-forwarded-proto") or request.url.scheme
    host = request.headers.get("x-forwarded-host") or request.url.netloc
    return f"{proto}://{host}"


@app.get("/api/config/public")
def public_config():
    """Owner-configured analytics IDs (empty until set in host env)."""
    return {"ok": True, "ga4_id": GA4_ID,
            "google_ads_id": GOOGLE_ADS_ID, "site_url": SITE_URL}


@app.get("/robots.txt")
def robots_txt(request: Request):
    base = _site_base(request)
    return Response(
        "User-agent: *\nAllow: /\nDisallow: /api/\n"
        f"Sitemap: {base}/sitemap.xml\n",
        media_type="text/plain")


@app.get("/sitemap.xml")
def sitemap_xml(request: Request):
    base = _site_base(request)
    urls = [f"{base}/", f"{base}/#/tools"] + [
        f"{base}/tools/{tid}" for tid in TOOL_SEO]
    body = "".join(
        f"<url><loc>{u}</loc><changefreq>weekly</changefreq></url>"
        for u in urls)
    return Response(
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'
        f"{body}</urlset>",
        media_type="application/xml")


def _inject_meta(html: str, title: str, description: str,
                 canonical: str, aggregate: dict | None = None) -> str:
    import html as _html
    import json as _json
    t = _html.escape(title, quote=True)
    d = _html.escape(description, quote=True)
    c = _html.escape(canonical, quote=True)
    ld_data = {
        "@context": "https://schema.org",
        "@type": "WebApplication",
        "name": "Wersely" if aggregate else title.split(" · ")[0],
        "description": description,
        "url": canonical,
        "applicationCategory": "UtilitiesApplication",
        "operatingSystem": "Any",
        "offers": {"@type": "Offer", "price": "0",
                   "priceCurrency": "INR"},
    }
    if aggregate:
        # Only real, live user reviews — never an invented rating.
        ld_data["slogan"] = "Your Documents. Perfectly Handled."
        ld_data["aggregateRating"] = {
            "@type": "AggregateRating", **aggregate}
    ld = _json.dumps(ld_data)
    meta = (
        f'<meta name="description" content="{d}" />'
        f'<meta property="og:title" content="{t}" />'
        f'<meta property="og:description" content="{d}" />'
        '<meta property="og:type" content="website" />'
        f'<meta property="og:url" content="{c}" />'
        '<meta name="twitter:card" content="summary" />'
        f'<link rel="canonical" href="{c}" />'
        f'<script type="application/ld+json">{ld}</script>')
    html = re.sub(r"<title>.*?</title>", f"<title>{t}</title>", html,
                  count=1, flags=re.S)
    html = re.sub(r'<meta name="description"[^>]*>', "", html, count=1)
    return html.replace("</head>", meta + "</head>", 1)


@app.get("/tools/{tool_id}")
def tool_landing(tool_id: str, request: Request):
    """Ad/SEO landing page for one tool (SPA + injected meta)."""
    entry = TOOL_SEO.get(tool_id)
    if entry is None:
        raise HTTPException(404, "Tool not found.")
    name, blurb = entry
    title = f"{name} Online Free · Wersely"
    description = (f"{blurb} Free online {name.lower()} tool by "
                   "Wersely — no account needed, files processed "
                   "privately and auto-deleted.")
    canonical = f"{_site_base(request)}/tools/{tool_id}"
    index = Path(STATIC_DIR) / "index.html" if STATIC_DIR else None
    if index is not None and index.is_file():
        return HTMLResponse(_inject_meta(
            index.read_text(encoding="utf-8"), title, description,
            canonical))
    # No built frontend (API-only dev): minimal honest landing stub,
    # still carrying full OG/canonical/JSON-LD meta.
    stub = ("<!doctype html><html lang=\"en\"><head>"
            "<meta charset=\"utf-8\" /><title>Wersely</title>"
            '<meta name="description" content="" /></head><body>'
            f"<h1>{name}</h1><p>{description}</p>"
            f'<p><a href="/#/tool/{tool_id}">Open {name} on Wersely</a></p>'
            "</body></html>")
    return HTMLResponse(_inject_meta(stub, title, description, canonical))


@app.get("/")
def home_landing(request: Request):
    """Homepage with canonical/OG meta injected (when frontend built)."""
    index = Path(STATIC_DIR) / "index.html" if STATIC_DIR else None
    if index is not None and index.is_file():
        return HTMLResponse(_inject_meta(
            index.read_text(encoding="utf-8"),
            "Wersely — Your Documents. Perfectly Handled.",
            "Merge, compress, convert, organize and secure PDFs in one "
            "calm, private workspace. Free PDF tools, no account needed.",
            f"{_site_base(request)}/",
            aggregate=reviews_aggregate()))
    return JSONResponse({"ok": True, "app": APP_NAME,
                         "health": "/api/health"})


# ------------------------------------------------- serve built frontend
if STATIC_DIR and Path(STATIC_DIR).is_dir():
    app.mount("/", StaticFiles(directory=STATIC_DIR, html=True), name="static")

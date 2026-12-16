#!/usr/bin/env python3
"""Build a crawlable accommodation directory from the validated public snapshot."""
import argparse
from collections import defaultdict
from hashlib import sha256
from html import escape
from io import BytesIO
import json
import re
from pathlib import Path
import sys
from urllib.parse import urlencode

from build_property_previews import ROOT, SITE, cover_path, validate_source, load_cover_images
from build_whatsapp_catalogue import atomic_write
from property_routes import canonical_url
from site_chrome import SITE_FOOTER

MARKER = "<!-- PWANISTAYS_STAY_DIRECTORY_V1 -->"
TYPES = {"studio": "Studio", "villa": "Villa", **{
    f"{number}br": f"{number} bedroom" + ("s" if number > 1 else "") for number in range(1, 6)}}


THUMBNAIL_WIDTHS = (360, 720)
SOCIAL_IMAGE = SITE + "/images/experiences/watamu-turtle-bay-coast-960.webp"
AMENITIES = {
    "pool": ("Pool", r"\b(?:swimming|rooftop|private|shared|outdoor|indoor) pool\b|\bpool access\b|^pool$"),
    "wifi": ("Wi-Fi", r"\bwi[- ]?fi\b"),
    "ac": ("Air conditioning", r"\bair[- ]?condition(?:ing|er|ed)?\b|\ba/?c\b"),
    "parking": ("Parking", r"\bparking\b"),
}


def amenity_filters(row):
    lines = [re.sub(r"^[^\w]+", "", line.lower()).strip() for line in row.get("amenities", [])]
    return " ".join(
        key for key, (_, pattern) in AMENITIES.items()
        if any(re.search(pattern, line) and not re.search(
            r"\b(?:no|without|not|unavailable|on request|nearby|near|minutes? from)\b", line
        ) for line in lines)
    )


def filter_options(choices):
    return "".join(f'<option value="{escape(value, quote=True)}">{escape(label)}</option>'
                   for value, label in choices)


def build_thumbnails(snapshot):
    """Build public directory thumbnails from the verified, local original covers."""
    from PIL import Image, ImageOps

    result = {}
    output = ROOT / "images/stay-thumbnails"
    if output.is_symlink():
        raise ValueError("Refusing a symbolic thumbnail directory")
    for row in snapshot["properties"]:
        relative, _ = cover_path(row["seo_image"], row["id"])
        source = ROOT / relative
        variants = [output / f"{source.stem}-{width}.webp" for width in THUMBNAIL_WIDTHS]
        if any(path.is_symlink() for path in variants):
            raise ValueError("Refusing a symbolic thumbnail")
        if not all(path.is_file() for path in variants):
            try:
                with Image.open(source) as image:
                    cover = ImageOps.exif_transpose(image).convert("RGB")
                    for width, path in zip(THUMBNAIL_WIDTHS, variants):
                        if path.is_file():
                            continue
                        resized = ImageOps.fit(cover, (width, width * 2 // 3), Image.Resampling.LANCZOS)
                        buffer = BytesIO()
                        resized.save(buffer, "WEBP", quality=72, method=4)
                        atomic_write(path, buffer.getvalue())
            except (OSError, Image.DecompressionBombError):
                print(f"Using original cover for {row['id']}; thumbnail generation failed.", file=sys.stderr)
                continue
        result[row["id"]] = tuple("/" + path.relative_to(ROOT).as_posix() for path in variants)
    return result


def render(snapshot, thumbnails=None):
    thumbnails = thumbnails or {}
    rows = validate_source(snapshot)
    urls = {row["id"]: canonical_url(row) for row in rows}
    if len(set(urls.values())) != len(rows):
        raise ValueError("Multiple properties resolve to the same canonical URL")
    groups = defaultdict(list)
    for row in rows:
        groups[row.get("location") or "Other locations"].append(row)
    locations = filter_options((location, location) for location in sorted(groups))
    unit_types = {row["unit_type"] for row in rows if row.get("unit_type")}
    types = filter_options((unit_type, TYPES.get(unit_type, unit_type)) for unit_type in sorted(unit_types))
    amenities = "".join(f'<label><input type="checkbox" name="amenity" value="{key}"> {label}</label>'
                        for key, (label, _) in AMENITIES.items())
    links, sections, ordered_rows = [], [], []
    for location, items in sorted(groups.items()):
        anchor = "location-" + sha256(location.encode()).hexdigest()[:12]
        links.append(f'<a href="#{anchor}">{escape(location)} ({len(items)})</a>')
        cards = []
        for row in sorted(items, key=lambda item: (item["title"].casefold(), item["id"])):
            ordered_rows.append(row)
            url = urls[row["id"]].removeprefix(SITE)
            image_url = row.get("seo_image") or row["images"][0]
            responsive = ""
            if row["id"] in thumbnails:
                small, large = thumbnails[row["id"]]
                image_url = small
                responsive = (f' srcset="{small} 360w, {large} 720w"'
                              ' sizes="(max-width: 580px) calc(100vw - 40px), '
                              '(max-width: 900px) calc(50vw - 42px), '
                              '(max-width: 1312px) calc(33vw - 52px), 386px"')
            cards.append(f'''<article class="directory-card" data-property-id="{row['id']}" data-unit-type="{escape(row.get('unit_type') or '', quote=True)}" data-amenities="{amenity_filters(row)}">
  <a href="{url}" tabindex="-1" aria-hidden="true"><img src="{escape(image_url, quote=True)}"{responsive} alt="{escape(row['title'], quote=True)} — property photo" loading="lazy" decoding="async" width="640" height="426"></a>
  <div class="directory-card-copy"><h3><a href="{url}">{escape(row['title'])}</a></h3>
  <p>{escape(location)} · {escape(TYPES.get(row.get('unit_type'), row.get('unit_type') or 'Holiday accommodation'))}</p>
  <a class="directory-share" href="{escape('https://wa.me/?' + urlencode({'text': row['title'] + chr(10) + urls[row['id']]}), quote=True)}" target="_blank" rel="noopener noreferrer" aria-label="Share {escape(row['title'], quote=True)} on WhatsApp">Share on WhatsApp</a>
  <button type="button" class="directory-save" aria-pressed="false" aria-label="Save {escape(row['title'], quote=True)} to shortlist" hidden>Save to shortlist</button></div>
</article>''')
        mobile_more = (f'<button type="button" class="directory-view-all directory-view-all-mobile" aria-expanded="false" data-total="{len(items)}" data-label="View all {escape(location, quote=True)} stays ({len(items)})">View all {escape(location)} stays ({len(items)})</button>'
                       if len(items) > 4 else '')
        desktop_more = (f'<button type="button" class="directory-view-all directory-view-all-desktop" aria-expanded="false" data-total="{len(items)}" data-label="View all {escape(location, quote=True)} stays ({len(items)})">View all {escape(location)} stays ({len(items)})</button>'
                        if len(items) > 6 else '')
        sections.append(f'<section id="{anchor}" class="directory-section" data-location="{escape(location, quote=True)}"><h2>Stays in {escape(location)}</h2><div class="directory-grid">' + "\n".join(cards) + '</div>' + mobile_more + desktop_more + '</section>')
    schema = {"@context": "https://schema.org", "@type": "CollectionPage",
              "@id": SITE + "/stays", "url": SITE + "/stays",
              "name": "Coastal apartments, villas and holiday stays | PwaniStays",
              "breadcrumb": {"@type": "BreadcrumbList", "itemListElement": [
                  {"@type": "ListItem", "position": 1, "name": "Home", "item": SITE + "/"},
                  {"@type": "ListItem", "position": 2, "name": "Accommodation", "item": SITE + "/stays"}]},
              "mainEntity": {"@type": "ItemList", "numberOfItems": len(rows),
                  "itemListElement": [{"@type": "ListItem", "position": index + 1,
                     "url": urls[row["id"]], "name": row["title"]} for index, row in enumerate(ordered_rows)]}}
    structured = json.dumps(schema, ensure_ascii=False).replace("<", "\\u003c").replace(">", "\\u003e").replace("&", "\\u0026")
    return f'''<!DOCTYPE html>
<html lang="en">
{MARKER}
<head>
  <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Coastal Apartments, Villas &amp; Holiday Stays | PwaniStays</title>
  <meta name="description" content="Browse PwaniStays apartments, villas and holiday accommodation by location, including Nyali, Bamburi, Diani, Shanzu, Kilifi and Malindi. View photos and request rates.">
  <meta name="robots" content="index,follow,max-image-preview:large">
  <link rel="canonical" href="{SITE}/stays">
  <meta property="og:type" content="website"><meta property="og:url" content="{SITE}/stays">
  <meta property="og:title" content="Coastal Apartments, Villas &amp; Holiday Stays | PwaniStays">
  <meta property="og:description" content="Browse coastal accommodation by location and view each unit’s photos and amenities.">
  <meta property="og:site_name" content="PwaniStays"><meta property="og:locale" content="en_KE">
  <meta property="og:image" content="{SOCIAL_IMAGE}">
  <meta property="og:image:width" content="960"><meta property="og:image:height" content="720">
  <meta property="og:image:alt" content="The coastline at Turtle Bay in Watamu, Kenya">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="Coastal Apartments, Villas &amp; Holiday Stays | PwaniStays">
  <meta name="twitter:description" content="Explore apartments, villas and holiday stays by location on Kenya’s coast.">
  <meta name="twitter:image" content="{SOCIAL_IMAGE}">
  <meta name="twitter:image:alt" content="The coastline at Turtle Bay in Watamu, Kenya">
  <meta name="theme-color" content="#0d7a5f">
  <link rel="icon" href="/favicon-32x32.png"><link rel="stylesheet" href="/header.css">
  <link rel="stylesheet" href="/about.css?v=1"><link rel="stylesheet" href="/stay-directory.css?v=4">
  <script src="/i18n.js" defer></script><script src="/header-loader.js" defer></script>
  <script src="/listing-utils.js?v=5" defer></script><script src="/stay-directory.js?v=2" defer></script>
  <script type="application/ld+json">{structured}</script>
</head>
<body class="about-page directory-page">
  <a class="about-skip" href="#main-content">Skip to content</a>
  <div id="site-header"></div>
  <main id="main-content" class="about-main" tabindex="-1">
    <div class="directory-intro">
      <div class="about-wrap">
        <nav class="directory-breadcrumb" aria-label="Breadcrumb"><a href="/">Home</a> / <span aria-current="page">Accommodation</span></nav>
        <h1>Find a stay on <em>Kenya’s coast.</em></h1>
        <p>Browse {len(rows)} apartments, villas and holiday stays. Open a listing to see photos and amenities, then request a quote for your dates.</p>
        <a class="about-text-link" href="/guides/">Compare coastal areas <span aria-hidden="true">→</span></a>
      </div>
    </div>
    <div class="about-wrap directory-list">
      <form id="stay-filters" class="directory-filters" aria-label="Filter accommodation" hidden>
        <div class="directory-filter-fields">
          <label>Area <select name="area"><option value="">All areas</option>{locations}</select></label>
          <label>Property type <select name="type"><option value="">All types</option>{types}</select></label>
          <label>Search by name <input type="search" name="search" placeholder="e.g. Aqua Garden"></label>
        </div>
        <fieldset class="directory-amenities"><legend>Amenities</legend>{amenities}</fieldset>
        <div class="directory-filter-footer"><p id="stay-result-count" role="status"></p><button type="reset" class="directory-quiet">Clear filters</button></div>
      </form>
      <nav class="directory-locations" aria-label="Browse accommodation by location">{' '.join(links)}</nav>
      <p id="stay-no-results" class="directory-empty" hidden>No stays match these filters. Try a different area or remove an amenity.</p>
      {''.join(sections)}
      <p class="directory-next"><a href="/how-it-works">How booking works</a> · <a href="/experiences">Explore experiences</a> · <a href="/#contact">Contact PwaniStays</a></p>
    </div>
  </main>
  <button type="button" id="open-shortlist" class="directory-primary directory-shortlist-dock" aria-haspopup="dialog" hidden>View shortlist (<span id="shortlist-count">0</span>)</button>
  <p id="shortlist-feedback" class="directory-feedback" role="status"></p>
  <dialog id="stay-shortlist" class="directory-shortlist" aria-labelledby="shortlist-title">
    <div class="directory-shortlist-head"><h2 id="shortlist-title">Your shortlist</h2><button type="button" id="close-shortlist" class="directory-quiet">Close</button></div>
    <ol id="shortlist-items"></ol>
    <p id="shortlist-empty" hidden>Your shortlist is empty. Save a stay to add it here.</p>
    <form id="shortlist-form">
      <p>Send your saved stays in one WhatsApp message. Our team will confirm rates and availability.</p>
      <div class="directory-shortlist-fields">
        <label>Check-in <input name="checkin" type="date"></label>
        <label>Check-out <input name="checkout" type="date"></label>
        <label>Guests <input name="guests" type="number" min="1" max="100" step="1" inputmode="numeric"></label>
      </div>
      <p id="shortlist-error" role="alert"></p>
      <button type="submit" class="directory-primary">Request quotes on WhatsApp</button>
    </form>
  </dialog>
  {SITE_FOOTER}
</body></html>
'''


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, default=ROOT / "catalogue/properties.json")
    parser.add_argument("--output", type=Path, default=ROOT / "stays.html")
    parser.add_argument("--covers", type=Path)
    args = parser.parse_args(argv)
    try:
        snapshot = json.loads(args.source.read_text(encoding="utf-8"))
        covers = args.covers or ROOT / "catalogue/cover-images.json"
        thumbnails = None
        if args.covers or covers.exists():
            snapshot = load_cover_images(snapshot, covers)
            thumbnails = build_thumbnails(snapshot)
        result = render(snapshot, thumbnails)
        if args.output.is_symlink():
            raise ValueError("Refusing a symbolic directory output")
        if args.output.exists() and MARKER not in args.output.read_text(encoding="utf-8"):
            raise ValueError("Refusing to replace an unowned directory page")
        data = result.encode("utf-8")
        if not args.output.exists() or args.output.read_bytes() != data:
            atomic_write(args.output, data)
        print("Generated crawlable accommodation directory")
        return 0
    except Exception:
        print("DIRECTORY ERROR: Could not safely generate accommodation directory", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())

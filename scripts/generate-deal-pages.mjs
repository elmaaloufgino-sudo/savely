import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = process.cwd();
const BASE_URL = "https://fyndaren.se";
const OUT_DIR = join(ROOT, "fynd");
const MAX_CHECK_AGE_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
const today = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Europe/Stockholm",
  year: "numeric",
  month: "2-digit",
  day: "2-digit"
}).format(new Date());
const todayMs = Date.parse(today + "T00:00:00Z");
const freshnessCutoff = new Date(todayMs - MAX_CHECK_AGE_DAYS * DAY_MS).toISOString().slice(0, 10);

const html = value => String(value ?? "").replace(/[&<>"']/g, ch => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
}[ch]));
const validHttps = value => {
  try {
    const url = new URL(String(value || ""));
    return url.protocol === "https:" ? url.href : "";
  } catch {
    return "";
  }
};
const slugify = value => String(value || "")
  .normalize("NFD")
  .replace(/\p{M}/gu, "")
  .toLocaleLowerCase("sv-SE")
  .replace(/[^a-z0-9]+/g, "-")
  .replace(/^-+|-+$/g, "")
  .slice(0, 90) || "erbjudande";
const money = value => Number(value).toLocaleString("sv-SE", {
  minimumFractionDigits: Number(value) % 1 ? 2 : 0,
  maximumFractionDigits: 2
}) + " kr";
const dateLabel = value => {
  if (!value) return "";
  const parsed = new Date(String(value).slice(0, 10) + "T12:00:00Z");
  return Number.isNaN(parsed.getTime()) ? String(value) : new Intl.DateTimeFormat("sv-SE", {
    day: "numeric", month: "long", year: "numeric", timeZone: "UTC"
  }).format(parsed);
};
const validDate = value => /^\d{4}-\d{2}-\d{2}$/.test(String(value || "").slice(0, 10))
  ? String(value).slice(0, 10)
  : "";

const appHtml = readFileSync(join(ROOT, "app.html"), "utf8");
const supabaseUrl = appHtml.match(/const SUPABASE_URL='([^']+)'/)?.[1];
const publicKey = appHtml.match(/const SUPABASE_KEY='([^']+)'/)?.[1];
if (!supabaseUrl || !publicKey) throw new Error("Could not read the public Supabase configuration from app.html.");

const endpoint = new URL("/rest/v1/deals", supabaseUrl);
endpoint.searchParams.set("select", "id,store,name,category,price,old_price,verified_30d_price,price_source_url,minimum_total,plan_source_url,plan_monthly,plan_months,plan_fees,unit_text,membership,affiliate_url,shop_url,valid_to,valid_until,checked_on,conditions,image_url");
endpoint.searchParams.set("order", "id.asc");
const PAGE_SIZE = 500;
const rows = [];
let lastId = null;
while (true) {
  endpoint.searchParams.set("limit", String(PAGE_SIZE));
  if (lastId !== null) endpoint.searchParams.set("id", "gt." + lastId);
  const response = await fetch(endpoint, {
    headers: {
      apikey: publicKey,
      Authorization: "Bearer " + publicKey,
      Accept: "application/json"
    },
    cache: "no-store"
  });
  if (!response.ok) throw new Error("Supabase deal read failed: HTTP " + response.status);
  const page = await response.json();
  if (!Array.isArray(page)) throw new Error("Supabase did not return a deal list.");
  if (!page.length) break;
  const nextId = Number(page[page.length - 1].id);
  if (!Number.isSafeInteger(nextId) || (lastId !== null && nextId <= lastId)) {
    throw new Error("Supabase pagination did not advance.");
  }
  rows.push(...page);
  lastId = nextId;
}
if (!rows.length) throw new Error("Empty deal list; refusing to overwrite generated pages.");

const deals = rows.filter(deal => {
  const price = Number(deal.price);
  return deal.id != null && deal.name && deal.store && Number.isFinite(price) && price > 0;
});

// Editorial price check from 18 November. Apply only to the verified offer terms.
for (const deal of deals) {
  if (Number(deal.id) === 423 && deal.store === "JYSK" &&
      deal.name === "TRAPPEDAL hallmöbel, beige" && Number(deal.price) === 600 &&
      Number(deal.old_price) === 1199 && deal.valid_to === "2026-11-29") {
    if (!deal.checked_on || deal.checked_on < "2026-11-18") deal.checked_on = "2026-11-18";
    deal.editorialDescription = "TRAPPEDAL hallmöbel i beige kostar 600 kr hos JYSK till och med 29 november. Spara 599 kr jämfört med lägsta pris de senaste 30 dagarna. Frakt kan tillkomma.";
  }
}

const verifiedImageByDealId = {
  201: "https://media.apotea.se/product-images/XL/mittval-myfocus-100-tabletter-0.jpg",
  202: "https://media.apotea.se/product-images/XL/mittval-kvinna-100-tabletter-1-6.jpg",
  203: "https://media.apotea.se/product-images/XL/mittval-sport-100-tabletter-1-6.jpg",
  204: "https://www.laroche-posay.se/-/media/project/loreal/brand-sites/lrp/emea/nordics/products/toleriane/toleriane-foam-in-gel-hydrating-purifying-double-cleanser/lrp-toleriane-foam-in-gel-hydrating-purifying-double-cleanser-pack-front.png?amp%3Bch=600&amp%3Bcw=600&amp%3Bcy=0&cx=0&hash=ED2BD6B8F13C41CAF2507CF48731B9B8",
  205: "https://media.meds.se/meds/images/7319861019902_1/460/460/fill/c/aco-deo-sensitive-50-ml.jpg",
  206: "https://luxplus.imgix.net/content/product/image/72116-63136-1669804131.jpg?auto=format&w=800&h=800&fill-color=FFFFFF&fill=solid&fit=fillmax&dpr=1",
  207: "https://www.apoteket.se/produktbilder/Validoo/702655js.jpg",
  208: "https://biosalma.se/wp-content/uploads/2024/06/Magnesium-375mg-1.png"
};

const categoryOf = deal => deal.category === "Mat" ? "Mat & Dryck" : deal.category;
const categories = new Set(['Alla','Mat & Dryck','Skönhet & Personlig vård','Hem & Inredning','Elektronik','Apotek','Kläder','Bygg & Hemmafix'].filter(category => category !== "Alla"));
function relatedOffers(deal, byCategory) {
  const category = categoryOf(deal);
  if (!categories.has(category)) return "";
  const seen = new Set([slugify(deal.name)]);
  const cards = [];
  for (const item of byCategory.get(category) || []) {
    const name = slugify(item.name);
    if (seen.has(name)) continue;
    seen.add(name);
    const href = "/fynd/" + slugify(item.store + " " + item.name) + "-" + Number(item.id) + "/";
    const image = validHttps(item.image_url) || validHttps(verifiedImageByDealId[item.id]);
    const photo = image ? '<img loading="lazy" decoding="async" width="64" height="64" alt="" src="' + html(image) + '">' : "";
    cards.push('<a class="related-item" href="' + html(href) + '">' + photo + '<span><small>' + html(item.store) + '</small><strong>' + html(item.name) + '</strong><b>' + html(money(item.price)) + '</b></span></a>');
    if (cards.length === 3) break;
  }
  const link = '<a class="related-link" href="/app.html?category=' + encodeURIComponent(category) + '">Se fler fynd inom ' + html(category) + '</a>';
  return '<section class="related">' + (cards.length ? '<h2>Fler fynd i samma kategori</h2>' + cards.join("") : "") + link + '</section>';
}

function undatedPage(deal, canonical) {
  const title = html(deal.name + " hos " + deal.store);
  return [
    '<!doctype html><html lang="sv"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    '<meta name="robots" content="noindex,follow">',
    '<link rel="canonical" href="' + html(canonical) + '">',
    '<title>' + title + ' | Fyndaren</title>',
    '<style>body{margin:0;background:#141418;color:#f3f3f5;font:1rem/1.6 system-ui}main{max-width:38rem;margin:auto;padding:3rem 1.5rem}a{color:#e6ca65}h1{line-height:1.2}</style><script src="/cookie-consent.js"></script></head>',
    '<body><main><a href="/">Fyndaren</a><h1>' + title + '</h1>',
    '<p>Erbjudandet visas inte längre. Det saknar ett bekräftat slutdatum.</p>',
    '<a href="/fynd/">Se aktuella erbjudanden</a><p><a href="/cookiepolicy.html">Cookiepolicy</a> · <button type="button" data-fynd-cookie-settings>Cookieinställningar</button></p></main></body></html>'
  ].join("\n");
}

function makePage(deal, byCategory) {
  const id = Number(deal.id);
  const slug = slugify(deal.store + " " + deal.name) + "-" + id;
  const canonical = BASE_URL + "/fynd/" + slug + "/";
  const validTo = validDate(deal.valid_to);
  if (!validTo) return undatedPage(deal, canonical);
  const checkedOn = validDate(deal.checked_on);
  const expired = !!validTo && validTo < today;
  const recentlyChecked = !!checkedOn && checkedOn <= today && checkedOn >= freshnessCutoff;
  const indexable = !expired && recentlyChecked;
  const image = validHttps(deal.image_url) || validHttps(verifiedImageByDealId[id]);
  const imageUrl = image || BASE_URL + "/icon-512.png";
  const direct = validHttps(deal.shop_url);
  const retailer = validHttps(deal.affiliate_url) || direct;
  const isAffiliate = !!validHttps(deal.affiliate_url);
  const price = money(deal.price);
  const oldPrice = Number(deal.old_price);
  const basis = deal.verified_30d_price != null && Number(deal.verified_30d_price) === oldPrice && validHttps(deal.price_source_url);
  const planSource = validHttps(deal.plan_source_url);
  const previousPrice = Number.isFinite(oldPrice) && oldPrice > Number(deal.price)
    ? '<p class="old-price">' + (basis ? '<a href="' + html(basis) + '">Verifierat lägsta pris 30 dagar</a>' : 'Tidigare pris enligt kampanjuppgiften') + ': <s>' + html(money(oldPrice)) + '</s></p>'
    : "";
  const expiry = validTo
    ? "Gäller till och med " + dateLabel(validTo)
    : String(deal.valid_until || "").trim();
  const checked = checkedOn ? "Senast kontrollerat " + dateLabel(checkedOn) : "";
  const conditions = String(deal.conditions || "").replace(/LAST_CHANCE_IMAGE/g, "").trim();
  const description = (!expired && deal.editorialDescription) || [
    deal.name + " hos " + deal.store + " för " + price + ".",
    expiry ? expiry + "." : "",
    checked ? checked + "." : ""
  ].filter(Boolean).join(" ").slice(0, 300);
  let safeRetailer = retailer;
  if (isAffiliate) {
    const url = new URL(retailer);
    if (/^(?:[a-z0-9-]+\.)*awin1\.com$/i.test(url.hostname)) {
      url.searchParams.set("cons", "0");
      for (const key of [...url.searchParams.keys()]) if (/^clickref\d*$/i.test(key)) url.searchParams.delete(key);
      safeRetailer = url.href;
    } else {
      safeRetailer = direct && !/^(?:[a-z0-9-]+\.)*awin1\.com$/i.test(new URL(direct).hostname) ? direct : "/app.html?deal=" + encodeURIComponent(id);
    }
  }
  const retailerButton = !expired && retailer
    ? '<a class="primary" data-fynd-shop data-fynd-deal="' + id + '" ' + (isAffiliate ? 'data-fynd-affiliate="' + html(retailer) + '" data-fynd-direct="' + html(direct || "") + '" ' : '') + 'href="' + html(safeRetailer) + '" target="_blank" rel="' +
      (isAffiliate ? "sponsored nofollow noopener noreferrer" : "noopener noreferrer") + '">' +
      (isAffiliate ? "Till butiken" : "Till erbjudandet") + ' ↗</a>'
    : "";
  const stateNotice = expired
    ? '<p class="notice expired">Det här erbjudandet har gått ut. Se Fyndaren för aktuella erbjudanden.</p>'
    : (!recentlyChecked
      ? '<p class="notice">Det här erbjudandet är inte kontrollerat under de senaste ' + MAX_CHECK_AGE_DAYS + ' dagarna. Kontrollera alltid aktuellt pris och villkor hos butiken.</p>'
      : "");

  return [
    '<!doctype html>',
    '<html lang="sv">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<title>' + html(deal.name) + ' hos ' + html(deal.store) + ' – ' + html(price) + ' | Fyndaren</title>',
    '<meta name="description" content="' + html(description) + '">',
    '<meta name="robots" content="' + (indexable ? "index,follow" : "noindex,follow") + '">',
    '<link rel="canonical" href="' + html(canonical) + '">',
    '<meta name="theme-color" content="#090909">',
    '<meta property="og:type" content="website">',
    '<meta property="og:site_name" content="Fyndaren">',
    '<meta property="og:title" content="' + html(deal.name) + ' hos ' + html(deal.store) + ' – ' + html(price) + '">',
    '<meta property="og:description" content="' + html(description) + '">',
    '<meta property="og:url" content="' + html(canonical) + '">',
    '<meta property="og:image" content="' + html(imageUrl) + '">',
    '<meta property="og:image:alt" content="' + html(deal.name) + '">',
    '<meta name="twitter:card" content="summary_large_image">',
    '<meta name="twitter:title" content="' + html(deal.name) + ' hos ' + html(deal.store) + '">',
    '<meta name="twitter:description" content="' + html(description) + '">',
    '<meta name="twitter:image" content="' + html(imageUrl) + '">',
    '<style>',
    ':root{color-scheme:dark;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;background:#090909;color:#f7f7f7}',
    '*{box-sizing:border-box}body{margin:0;min-height:100vh;padding:28px 16px 48px;background:radial-gradient(100% 40% at 50% 0,rgba(212,175,55,.12),transparent 70%),#090909}',
    'main{max-width:720px;margin:0 auto}.brand{color:#e6ca65;font-weight:800;letter-spacing:.08em;text-decoration:none}',
    'article{margin-top:22px;padding:20px;border:1px solid rgba(212,175,55,.25);border-radius:22px;background:#141414;box-shadow:0 18px 55px rgba(0,0,0,.28)}',
    'img{display:block;width:100%;max-height:380px;object-fit:contain;background:#fff;border-radius:14px}',
    '.store{margin:20px 0 6px;color:#e6ca65;font-size:12px;font-weight:800;letter-spacing:.08em;text-transform:uppercase}',
    'h1{margin:0 0 14px;font-size:clamp(24px,5vw,36px);line-height:1.2}',
    '.price{font-size:32px;font-weight:900;color:#f0d77e}.old-price{color:#bbb;font-size:14px;margin:5px 0 14px}',
    '.info,.notice{margin:14px 0;padding:12px;border:1px solid rgba(255,255,255,.09);border-radius:12px;color:#ddd;line-height:1.55}',
    '.notice{border-color:rgba(230,202,101,.32);background:rgba(212,175,55,.08)}.notice.expired{border-color:rgba(220,65,65,.45);background:rgba(220,65,65,.09)}',
    '.related{margin-top:24px}.related h2{font-size:1.2rem}.related-item{display:flex;align-items:center;gap:12px;padding:10px 0;border-bottom:1px solid #494333;color:inherit;text-decoration:none}.related-item img{object-fit:contain;background:white;border-radius:8px}.related-item span{min-width:0;overflow-wrap:anywhere}.related-item strong,.related-item small,.related-item b{display:block}.related-item b,.related-link{color:#e6ca65}.related-link{display:inline-block;padding:14px 0;font-weight:700}',
    '.actions{display:grid;gap:10px;margin-top:20px}.primary,.secondary{display:block;padding:14px 16px;border-radius:12px;text-align:center;text-decoration:none;font-weight:800}',
    '.primary{background:linear-gradient(135deg,#d4af37,#e6ca65);color:#090909}.secondary{border:1px solid rgba(230,202,101,.38);color:#e6ca65;background:rgba(255,255,255,.03)}',
    'footer{color:#999;line-height:1.5;margin-top:22px;font-size:12px}button{font:inherit;cursor:pointer}',
    '</style>',
    '<script src="/cookie-consent.js"></script>',
    '</head>',
    '<body><main>',
    '<a class="brand" href="/">FYNDAREN</a>',
    '<article>',
    image ? '<img src="' + html(image) + '" alt="' + html(deal.name) + '" loading="eager">' : "",
    '<p class="store">' + html(deal.store) + ' · ' + html(deal.category || "") + '</p>',
    '<h1>' + html(deal.name) + '</h1>',
    '<div class="price">' + html(price) + '</div>',
    previousPrice,
    planSource && deal.minimum_total != null ? '<p class="info"><b>Minst ' + html(money(deal.minimum_total)) + ' med abonnemang</b> · ' + html(money(deal.price)) + ' + ' + html(String(deal.plan_months)) + ' mån × ' + html(money(deal.plan_monthly)) + ' + avgifter ' + html(money(deal.plan_fees)) + '. <a href="' + html(planSource) + '">Abonnemangsvillkor</a></p>' : "",
    deal.unit_text ? '<p class="info"><b>Jämförpris:</b> ' + html(deal.unit_text) + '</p>' : "",
    deal.membership ? '<p class="info"><b>Medlemskap:</b> ' + html(deal.membership) + '</p>' : "",
    !expired && deal.editorialDescription ? '<p class="info">' + html(deal.editorialDescription) + '</p>' :
    conditions ? '<p class="info"><b>Villkor:</b> ' + html(conditions) + '</p>' : "",
    expiry ? '<p class="info"><b>Giltighet:</b> ' + html(expiry) + '</p>' : "",
    checked ? '<p class="info">' + html(checked) + '</p>' : "",
    stateNotice,
    expired ? relatedOffers(deal, byCategory) : "",
    '<div class="actions">',
    retailerButton,
    '<a class="secondary" href="' + (expired ? "/app.html" : "../../app.html?deal=" + encodeURIComponent(id)) + '">' +
      (expired ? "Se aktuella erbjudanden i Fyndarens app" : "Öppna fyndet i Fyndarens app") + '</a>',
    '<button class="secondary" id="share" type="button">Dela detta fynd</button>',
    '</div>',
    expired ? "" : relatedOffers(deal, byCategory),
    '</article>',
    '<footer>Priser och villkor kan ändras. Kontrollera alltid uppgifterna hos butiken före köp. Vissa butikslänkar kan vara annonslänkar. Fyndaren kan få provision utan extra kostnad för dig.<br><a href="/integritetspolicy.html">Integritetspolicy</a> · <a href="/om-oss.html">Om Fyndaren</a> · <a href="/cookiepolicy.html">Cookiepolicy</a> · <button type="button" data-fynd-cookie-settings>Cookieinställningar</button></footer>',
    '</main>',
    '<script>',
    'const shareButton=document.getElementById("share");',
    'shareButton.addEventListener("click",async()=>{',
    '  const data={title:document.title,text:"Hitta erbjudandet på Fyndaren",url:location.href};',
    '  if(navigator.share){try{await navigator.share(data);return}catch(error){if(error&&error.name==="AbortError")return}}',
    '  try{await navigator.clipboard.writeText(location.href);shareButton.textContent="Länken kopierades"}catch(error){window.prompt("Kopiera länken:",location.href)}',
    '});',
    '</script>',
    '</body></html>'
  ].join("\n");
}


function makeCatalogPage(catalogDeals) {
  const description = "Aktuella fynd från svenska butiker på Fyndaren. " +
    catalogDeals.length + " erbjudanden som inte har passerat giltighetstiden och har kontrollerats under de senaste " +
    MAX_CHECK_AGE_DAYS + " dagarna.";
  const entries = catalogDeals.map(deal => {
    const slug = slugify(deal.store + " " + deal.name) + "-" + Number(deal.id);
    const validTo = validDate(deal.valid_to);
    const expiry = validTo
      ? "Gäller till och med " + dateLabel(validTo)
      : String(deal.valid_until || "").trim();
    return [
      '<li><a class="deal" href="/fynd/' + html(slug) + '/">',
      '<span class="store">' + html(deal.store) + '</span>',
      '<span class="name">' + html(deal.name) + '</span>',
      '<span class="price">' + html(money(deal.price)) + '</span>',
      expiry ? '<span class="expiry">' + html(expiry) + '</span>' : "",
      deal.category ? '<span class="category">' + html(deal.category) + '</span>' : "",
      '</a></li>'
    ].join("");
  });
  const listing = entries.length
    ? '<ul class="deals">' + entries.join("\n") + '</ul>'
    : '<p class="empty">Det finns inga aktuella, nyligen kontrollerade fynd att visa just nu. Besök <a href="/app.html">Fyndaren</a> för att se appens erbjudanden.</p>';

  return [
    '<!doctype html>',
    '<html lang="sv">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<title>Alla aktuella fynd och erbjudanden | Fyndaren</title>',
    '<meta name="description" content="' + html(description) + '">',
    '<meta name="robots" content="index,follow">',
    '<link rel="canonical" href="' + BASE_URL + '/fynd/">',
    '<meta name="theme-color" content="#090909">',
    '<meta property="og:type" content="website">',
    '<meta property="og:site_name" content="Fyndaren">',
    '<meta property="og:title" content="Alla aktuella fynd och erbjudanden | Fyndaren">',
    '<meta property="og:description" content="' + html(description) + '">',
    '<meta property="og:url" content="' + BASE_URL + '/fynd/">',
    '<style>',
    ':root{color-scheme:dark;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;background:#090909;color:#f7f7f7}',
    '*{box-sizing:border-box}body{margin:0;min-height:100vh;background:radial-gradient(100% 36% at 50% 0,rgba(212,175,55,.13),transparent 72%),#090909}',
    'header,footer{border-color:rgba(212,175,55,.2);color:#aaa}header{border-bottom:1px solid;padding:20px 18px}',
    '.wrap{max-width:1040px;margin:0 auto}.brand{color:#e6ca65;font-weight:900;letter-spacing:.1em;text-decoration:none}',
    'main{max-width:1040px;margin:0 auto;padding:34px 18px 58px}h1{margin:0;color:#fff;font-size:clamp(28px,5vw,42px);line-height:1.15}',
    '.eyebrow{margin:0 0 10px;color:#e6ca65;font-size:12px;font-weight:800;letter-spacing:.13em;text-transform:uppercase}',
    '.intro{max-width:720px;color:#ccc;line-height:1.6;margin:14px 0 8px}.count{color:#e6ca65;font-weight:800;font-size:14px;margin:18px 0 20px}',
    '.deals{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr));gap:12px;list-style:none;margin:0;padding:0}',
    '.deal{height:100%;display:flex;flex-direction:column;gap:7px;padding:17px;border:1px solid rgba(212,175,55,.25);border-radius:16px;background:linear-gradient(150deg,rgba(255,255,255,.055),rgba(255,255,255,.02));color:inherit;text-decoration:none;transition:border-color .18s,background .18s}',
    '.deal:hover,.deal:focus-visible{border-color:#e6ca65;background:rgba(212,175,55,.08)}.store{color:#e6ca65;font-size:11px;font-weight:800;letter-spacing:.09em;text-transform:uppercase}',
    '.name{color:#fff;font-weight:750;line-height:1.4}.price{color:#e6ca65;font-size:21px;font-weight:900}.expiry,.category{color:#aaa;font-size:12px;line-height:1.45}',
    '.category{margin-top:auto;padding-top:4px}.empty{padding:22px;border:1px solid rgba(212,175,55,.25);border-radius:14px;color:#ccc;line-height:1.6}.empty a,footer a{color:#e6ca65}',
    'footer{border-top:1px solid;padding:20px 18px;font-size:12px;line-height:1.7}footer .wrap{display:flex;flex-wrap:wrap;gap:8px 18px}',
    '@media(prefers-reduced-motion:reduce){*{transition:none!important}}',
    '</style>',
    '<script src="/cookie-consent.js"></script>',
    '</head>',
    '<body>',
    '<header><div class="wrap"><a class="brand" href="/">FYNDAREN</a></div></header>',
    '<main>',
    '<p class="eyebrow">Smarta priser · Svenska butiker</p>',
    '<h1>Alla aktuella fynd</h1>',
    '<p class="intro">Här samlar vi erbjudanden som fortfarande gäller och har kontrollerats nyligen. Listan uppdateras automatiskt.</p>',
    '<p class="count">' + catalogDeals.length + ' aktuella fynd · Senast uppdaterad ' + html(dateLabel(today)) + '</p>',
    listing,
    '</main>',
    '<footer><div class="wrap"><a href="/">Startsidan</a><a href="/app.html">Öppna appen</a><a href="/om-oss.html">Om Fyndaren</a><a href="/integritetspolicy.html">Integritetspolicy</a><a href="/cookiepolicy.html">Cookiepolicy</a> · <button type="button" data-fynd-cookie-settings>Cookieinställningar</button></div></footer>',
    '</body>',
    '</html>'
  ].join("\n");
}

mkdirSync(OUT_DIR, { recursive: true });
const sitemapUrls = [
  BASE_URL + "/",
  BASE_URL + "/app.html",
  BASE_URL + "/om-oss.html",
  BASE_URL + "/integritetspolicy.html",
  BASE_URL + "/fynd/"
];
const knownSlugs = new Set();
const catalogDeals = new Set();

for (const deal of deals) {
  const slug = slugify(deal.store + " " + deal.name) + "-" + Number(deal.id);

  const validTo = validDate(deal.valid_to);
  const checkedOn = validDate(deal.checked_on);
  const expired = !!validTo && validTo < today;
  const recentlyChecked = !!checkedOn && checkedOn <= today && checkedOn >= freshnessCutoff;
  if (validTo && !expired && recentlyChecked) {
    sitemapUrls.push(BASE_URL + "/fynd/" + slug + "/");
    catalogDeals.add(deal);
  }
}

const sortedCatalogDeals = [...catalogDeals].sort((a, b) => {
  const aDate = validDate(a.valid_to) || "9999-12-31";
  const bDate = validDate(b.valid_to) || "9999-12-31";
  return aDate.localeCompare(bDate) || String(a.store).localeCompare(String(b.store), "sv");
});
const byCategory = new Map();
for (const item of sortedCatalogDeals) {
  if (!validDate(item.valid_to) || !(Number(item.old_price) > Number(item.price))) continue;
  const category = categoryOf(item);
  if (!byCategory.has(category)) byCategory.set(category, []);
  byCategory.get(category).push(item);
}
for (const deal of deals) {
  const slug = slugify(deal.store + " " + deal.name) + "-" + Number(deal.id);
  knownSlugs.add(slug);
  const directory = join(OUT_DIR, slug);
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "index.html"), makePage(deal, byCategory), "utf8");
}
writeFileSync(join(OUT_DIR, "index.html"), makeCatalogPage(sortedCatalogDeals), "utf8");

// Remove pages only when the underlying deal itself has been deleted.
for (const entry of readdirSync(OUT_DIR, { withFileTypes: true })) {
  if (entry.isDirectory() && !knownSlugs.has(entry.name)) {
    rmSync(join(OUT_DIR, entry.name), { recursive: true, force: true });
  }
}

const sitemap = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
  ...sitemapUrls.map(url => "  <url><loc>" + html(url) + "</loc></url>"),
  '</urlset>'
].join("\n");
writeFileSync(join(ROOT, "sitemap.xml"), sitemap, "utf8");
console.log("Generated " + deals.length + " offer pages; " + (sitemapUrls.length - 5) + " verified pages included in sitemap for " + today + ".");

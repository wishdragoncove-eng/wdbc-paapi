// fetch.js — Node 20+ (uses built-in fetch)
// Purpose: call PA-API once per day for <=10 ASINs, write docs/daily.json with image URLs.

import fs from "fs";
import crypto from "crypto";

// ---- YOUR ASINs (<=10 per GetItems request) ----
const ASINS = [
  "B08N9Q24M9",
  "B0CFGYFCYL",
  "B0D3WG125V",
  "B0D3ZRW4D6",
  "B08T95FF8K",
  "B0FCY4WPHV",
  "B00I937QEI",
  "B08FC3RZKZ",
  "B06ZYN7LLK",
];

// ---- Secrets provided by GitHub Actions (never hardcode) ----
const ACCESS_KEY = process.env.PAAPI_ACCESS_KEY;
const SECRET_KEY = process.env.PAAPI_SECRET_KEY;
const PARTNER_TAG = process.env.PARTNER_TAG;

// ---- PA-API endpoint (US marketplace) ----
const HOST = "webservices.amazon.com";
const REGION = "us-east-1";
const SERVICE = "ProductAdvertisingAPI";
const ENDPOINT = `https://${HOST}/paapi5/getitems`;

// --- helpers for AWS SigV4 ---
function hmac(key, str) { return crypto.createHmac("sha256", key).update(str).digest(); }
function sha256hex(str) { return crypto.createHash("sha256").update(str).digest("hex"); }

function authHeaders(payload) {
  const algorithm = "AWS4-HMAC-SHA256";
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "").slice(0, 15) + "Z"; // YYYYMMDDTHHMMSSZ
  const dateStamp = amzDate.slice(0, 8);

  const canonicalURI = "/paapi5/getitems";
  const canonicalQueryString = "";
  const canonicalHeaders =
    `content-encoding:amz-1.0\ncontent-type:application/json; charset=utf-8\nhost:${HOST}\nx-amz-date:${amzDate}\n`;
  const signedHeaders = "content-encoding;content-type;host;x-amz-date";
  const payloadHash = sha256hex(payload);

  const canonicalRequest = [
    "POST",
    canonicalURI,
    canonicalQueryString,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");

  const credentialScope = `${dateStamp}/${REGION}/${SERVICE}/aws4_request`;
  const stringToSign = [
    algorithm,
    amzDate,
    credentialScope,
    sha256hex(canonicalRequest),
  ].join("\n");

  const kDate = hmac(("AWS4" + SECRET_KEY), dateStamp);
  const kRegion = hmac(kDate, REGION);
  const kService = hmac(kRegion, SERVICE);
  const kSigning = hmac(kService, "aws4_request");
  const signature = crypto.createHmac("sha256", kSigning).update(stringToSign).digest("hex");

  const Authorization =
    `${algorithm} Credential=${ACCESS_KEY}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  return { Authorization, amzDate };
}

async function getItems(ids) {
  const body = {
    PartnerTag: PARTNER_TAG,
    PartnerType: "Associates",
    Marketplace: "www.amazon.com",
    ItemIds: ids,
    // Minimal resources for "images only" + title/link for alt/click
    Resources: [
      "Images.Primary.Large",
      "Images.Primary.Medium",
      "Images.Variants.Large",
      "ItemInfo.Title",
      "DetailPageURL",
    ],
  };
  const payload = JSON.stringify(body);
  const { Authorization, amzDate } = authHeaders(payload);

  const res = await fetch(ENDPOINT, {
    method: "POST",
    headers: {
      "content-encoding": "amz-1.0",
      "content-type": "application/json; charset=utf-8",
      "host": HOST,
      "x-amz-date": amzDate,
      "Authorization": Authorization,
      "x-amz-target": "com.amazon.paapi5.v1.ProductAdvertisingAPIv1.GetItems",
    },
    body: payload,
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`PA-API ${res.status} ${res.statusText} ${text}`);
  }
  return res.json();
}

function bestImage(item) {
  return (
    item?.Images?.Primary?.Large?.URL ||
    item?.Images?.Primary?.Medium?.URL ||
    item?.Images?.Variants?.[0]?.Large?.URL ||
    item?.Images?.Variants?.[0]?.Medium?.URL ||
    ""
  );
}

const r = await getItems(ASINS); // 9 ASINs => 1 call/day
const items = r.ItemsResult?.Items || [];

const out = {
  updatedAt: new Date().toISOString(),
  items: items.map(x => ({
    asin: x.ASIN,
    title: x.ItemInfo?.Title?.DisplayValue || "",
    link: x.DetailPageURL || "",
    image: bestImage(x) // Amazon-hosted URL (do NOT download/rehost)
  })),
};

fs.mkdirSync("docs", { recursive: true });
fs.writeFileSync("docs/daily.json", JSON.stringify(out, null, 2));
console.log(`Wrote docs/daily.json with ${out.items.length} items`);

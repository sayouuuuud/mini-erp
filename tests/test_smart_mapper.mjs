import assert from "node:assert/strict";
import { test } from "node:test";
import {
  detectMapping,
  normalizeProducts,
  normalizeProductsDetailed,
  inspectPayload,
  parsePriceValue,
  readSource,
  validateSource,
} from "../server/connectors.mjs";

test("parsePriceValue cleans currency symbols, codes, commas and rejects non-prices", () => {
  assert.equal(parsePriceValue(4.99), 4.99);
  assert.equal(parsePriceValue(0), 0);
  assert.equal(parsePriceValue("4.99"), 4.99);
  assert.equal(parsePriceValue("$4.99"), 4.99);
  assert.equal(parsePriceValue("10.50 USD"), 10.5);
  assert.equal(parsePriceValue("USD 19.99"), 19.99);
  assert.equal(parsePriceValue("1,250.75"), 1250.75);
  assert.equal(parsePriceValue("12,50 €"), 12.5);
  assert.equal(parsePriceValue("250 ج.م"), 250);
  assert.ok(Number.isNaN(parsePriceValue("")));
  assert.ok(Number.isNaN(parsePriceValue(null)));
  assert.ok(Number.isNaN(parsePriceValue(true)));
  assert.ok(Number.isNaN(parsePriceValue(-5)));
  assert.ok(Number.isNaN(parsePriceValue("2026-12-11")));
  assert.ok(Number.isNaN(parsePriceValue("https://example.com/12")));
  assert.ok(Number.isNaN(parsePriceValue("invalid")));
});

test("detectMapping handles non-standard container names like games, offers, response.catalog", () => {
  const payload = {
    status: "ok",
    games: [
      {
        game_id: "g-1",
        games: "PUBG Mobile 60 UC",
        cost_usd: "$0.99",
        icon: "https://cdn.example.com/pubg.png",
        desc: "Instant PUBG Mobile UC top-up for global accounts.",
        qty: "50",
        status: "in_stock",
      },
      {
        game_id: "g-2",
        games: "Free Fire 100 Diamonds",
        cost_usd: "$1.25",
        icon: "https://cdn.example.com/ff.webp",
        desc: "Official Free Fire diamonds delivery.",
        qty: "120",
        status: "available",
      },
    ],
  };

  const mapping = detectMapping(payload);
  assert.equal(mapping.items, "games");
  assert.equal(mapping.id, "game_id");
  assert.equal(mapping.name, "games");
  assert.equal(mapping.price, "cost_usd");
  assert.equal(mapping.image, "icon");
  assert.equal(mapping.description, "desc");
  assert.equal(mapping.stock, "qty");
  assert.equal(mapping.available, "status");

  const products = normalizeProducts(payload, { mapping, currency: "USD" });
  assert.equal(products.length, 2);
  assert.deepEqual(products[0], {
    externalId: "g-1",
    name: "PUBG Mobile 60 UC",
    price: 0.99,
    currency: "USD",
    image: "https://cdn.example.com/pubg.png",
    description: "Instant PUBG Mobile UC top-up for global accounts.",
    stock: 50,
    available: true,
  });
});

test("detectMapping disambiguates product array from sibling metadata arrays like categories and banners", () => {
  const payload = {
    banners: [{ url: "https://cdn.example/b1.jpg", label: "Sale" }],
    categories: [
      { id: 1, name: "Action" },
      { id: 2, name: "RPG" },
    ],
    response: {
      offers: [
        {
          _id: "offer-10",
          ItemTitle: "Valorant 1000 VP",
          UnitPrice: "9.50 USD",
          CoverPhoto: "https://cdn.example/val.jpg",
          About: "Riot Games Valorant Points digital delivery.",
          CategoryName: "Valorant",
        },
        {
          _id: "offer-11",
          ItemTitle: "Roblox 800 Robux",
          UnitPrice: "10.00 USD",
          CoverPhoto: "https://cdn.example/rbx.jpg",
          About: "Official Roblox gift voucher.",
          CategoryName: "Roblox",
        },
      ],
    },
  };

  const mapping = detectMapping(payload);
  assert.equal(mapping.items, "response.offers");
  assert.equal(mapping.id, "_id");
  assert.equal(mapping.name, "ItemTitle");
  assert.equal(mapping.price, "UnitPrice");
  assert.equal(mapping.image, "CoverPhoto");
  assert.equal(mapping.description, "About");
  assert.equal(mapping.game, "CategoryName");
});

test("detectMapping detects sparse optional fields (image, description, game) even when some rows have null", () => {
  const payload = {
    catalog: [
      {
        code: "P1",
        item: "Steam $10",
        price: 10,
        images: null,
        summary: null,
      },
      {
        code: "P2",
        item: "Steam $20",
        price: 20,
        images: ["https://cdn.example/steam20.png"],
        summary: "Redeemable on US Steam accounts.",
      },
      {
        code: "P3",
        item: "Steam $50",
        price: 50,
        images: [],
        summary: "",
      },
    ],
  };

  const mapping = detectMapping(payload);
  assert.equal(mapping.items, "catalog");
  assert.equal(mapping.id, "code");
  assert.equal(mapping.name, "item");
  assert.equal(mapping.price, "price");
  assert.equal(mapping.image, "images.0");
  assert.equal(mapping.description, "summary");

  const products = normalizeProducts(payload, { mapping, currency: "USD" });
  assert.equal(products.length, 3);
  assert.equal(products[0].image, undefined);
  assert.equal(products[1].image, "https://cdn.example/steam20.png");
  assert.equal(products[1].description, "Redeemable on US Steam accounts.");
});

test("detectMapping uses content-based heuristics when field names are completely unfamiliar", () => {
  const payload = {
    my_weird_list: [
      {
        k_ref: "X001",
        lbl_txt: "Call of Duty 80 CP",
        mabla8: "$1.10",
        sura_link: "https://cdn.example/cod.webp",
        tafaseel_long:
          "Official Call of Duty Mobile CP instant top-up directly via Player ID.",
      },
      {
        k_ref: "X002",
        lbl_txt: "Call of Duty 420 CP",
        mabla8: "$4.85",
        sura_link: "https://cdn.example/cod420.webp",
        tafaseel_long:
          "Fast automated delivery for Call of Duty Mobile CP packages worldwide.",
      },
    ],
  };

  const mapping = detectMapping(payload);
  assert.equal(mapping.items, "my_weird_list");
  assert.equal(mapping.id, "k_ref");
  assert.equal(mapping.name, "lbl_txt");
  assert.equal(mapping.price, "mabla8");
  assert.equal(mapping.image, "sura_link");
  assert.equal(mapping.description, "tafaseel_long");
});

test("detectMapping flattens nested games[].packages structures and inherits parent game name, image, description", () => {
  const payload = {
    games: [
      {
        id: "pubg",
        name: "PUBG Mobile",
        image: "https://cdn.example/pubg.png",
        description: "Global PUBG Mobile UC recharge.",
        packages: [
          { id: "1", title: "60 UC", price: 0.99 },
          { id: "2", title: "325 UC", price: 4.99 },
        ],
      },
      {
        id: "ff",
        name: "Free Fire",
        image: "https://cdn.example/ff.png",
        description: "Garena Free Fire Diamonds.",
        packages: [
          { id: "1", title: "100 Diamonds", price: 1.1 },
        ],
      },
    ],
  };

  const mapping = detectMapping(payload);
  assert.equal(mapping.items, "games[].packages");
  assert.equal(mapping.price, "price");
  assert.equal(mapping.game, "$parent.name");
  assert.equal(mapping.image, "$parent.image");
  assert.equal(mapping.description, "$parent.description");

  const products = normalizeProducts(payload, { mapping, currency: "USD" });
  assert.equal(products.length, 3);
  // Colliding child IDs across different parent games become unique composite IDs
  assert.equal(new Set(products.map((p) => p.externalId)).size, 3);
  assert.equal(products[0].game, "PUBG Mobile");
  assert.equal(products[0].image, "https://cdn.example/pubg.png");
  assert.equal(products[0].description, "Global PUBG Mobile UC recharge.");
  assert.equal(products[2].game, "Free Fire");
});

test("detectMapping supports keyed object-map catalogs like { games: { pubg: {...}, ff: {...} } }", () => {
  const payload = {
    games: {
      pubg_60: {
        title: "PUBG 60 UC",
        price: 1.0,
        logo: "https://cdn.example/pubg.jpg",
      },
      ff_100: {
        title: "Free Fire 100 Diamonds",
        price: 1.2,
        logo: "https://cdn.example/ff.jpg",
      },
    },
  };

  const mapping = detectMapping(payload);
  assert.equal(mapping.items, "games{}");
  assert.equal(mapping.id, "$key");
  assert.equal(mapping.name, "title");
  assert.equal(mapping.price, "price");
  assert.equal(mapping.image, "logo");

  const products = normalizeProducts(payload, { mapping, currency: "USD" });
  assert.equal(products.length, 2);
  assert.equal(products[0].externalId, "pubg_60");
  assert.equal(products[1].externalId, "ff_100");
});

test("normalizeProductsDetailed skips malformed rows when valid rows exist and reports skippedCount", async () => {
  const payload = {
    games: [
      { id: 1, name: "PUBG 60 UC", price: 1.0 },
      { id: 2, name: "Broken Item No Price", price: null },
      { id: 3, name: "", price: 2.5 },
      { id: 4, name: "Free Fire 100D", price: "$1.20" },
    ],
  };

  const mapping = detectMapping(payload);
  const detailed = normalizeProductsDetailed(payload, {
    mapping,
    currency: "USD",
  });
  assert.equal(detailed.products.length, 2);
  assert.equal(detailed.skippedCount, 2);
  assert.deepEqual(
    detailed.products.map((p) => p.externalId),
    ["1", "4"],
  );

  const config = validateSource({
    endpoint: "https://supplier.example/games",
    authType: "none",
  });
  const preview = await readSource(config, "", undefined, {
    preview: true,
    jsonReader: async () => payload,
  });
  assert.equal(preview.products.length, 2);
  assert.equal(preview.skippedCount, 2);
  assert.equal(preview.mapping.items, "games");
  assert.ok(Array.isArray(preview.availableFields));
  assert.ok(preview.availableFields.some((f) => f.path === "price"));
});

test("inspectPayload lists discovered fields and redacts API keys from sample values", () => {
  const payload = {
    games: [
      {
        id: "1",
        name: "Game A",
        price: 5,
        secret_echo: "super-secret-token-123",
      },
    ],
  };
  const info = inspectPayload(payload, "games", "super-secret-token-123");
  assert.ok(info.availableFields.some((f) => f.path === "name"));
  const leaked = info.availableFields.find((f) =>
    String(f.sample).includes("super-secret-token-123"),
  );
  assert.equal(leaked, undefined);
});

test("detectMapping handles localized object fields like name.en and description.en", () => {
  const payload = {
    data: {
      games: [
        {
          id: "g1",
          name: { en: "Genshin Impact 60 Genesis", ar: "قنشن إمباكت 60" },
          description: { en: "Instant top-up via UID", ar: "شحن فوري بالـ UID" },
          pricing: { usd: 0.99 },
          media: { thumbnail: "https://cdn.example/genshin.png" },
        },
      ],
    },
  };
  const mapping = detectMapping(payload);
  assert.equal(mapping.items, "data.games");
  assert.equal(mapping.price, "pricing.usd");
  assert.equal(mapping.image, "media.thumbnail");
  assert.ok(mapping.name === "name.en" || mapping.name === "name.ar");
  assert.ok(
    mapping.description === "description.en" ||
      mapping.description === "description.ar",
  );
});

test("detectMapping handles root array with no id field (falls back to unique name) and out_of_stock status", () => {
  const payload = [
    {
      game: "PUBG Mobile 60 UC",
      price: { amount: "0.99", currency: "USD" },
      images: [{ url: "https://cdn.example/pubg.png" }],
      details: "Fast automated delivery",
      stock_status: "out_of_stock",
    },
    {
      game: "PUBG Mobile 325 UC",
      price: { amount: "4.99", currency: "USD" },
      images: [{ url: "https://cdn.example/pubg325.png" }],
      details: "Fast automated delivery",
      stock_status: "in_stock",
    },
  ];
  const mapping = detectMapping(payload);
  assert.equal(mapping.items, "");
  assert.equal(mapping.name, "game");
  assert.equal(mapping.id, "game");
  assert.equal(mapping.price, "price.amount");
  assert.equal(mapping.image, "images.0.url");
  assert.equal(mapping.description, "details");
  assert.equal(mapping.available, "stock_status");

  const products = normalizeProducts(payload, { mapping, currency: "USD" });
  assert.equal(products.length, 2);
  assert.equal(products[0].available, false);
  assert.equal(products[1].available, true);
});

test("never treats a top-up quantity as a supplier price", () => {
  assert.throws(() => detectMapping([{id:1,item:"PUBG",diamonds:500}]));
});

test("supports a single keyed product and fields appearing after sampling", () => {
  const keyed = {games:{pubg:{name:"PUBG",price:5}}};
  assert.equal(normalizeProducts(keyed,{mapping:detectMapping(keyed),currency:"USD"})[0].externalId,"pubg");
  const rows=Array.from({length:31},(_,id)=>({id,name:"Game "+id,price:5}));
  rows[30].image="https://example.org/cover.png";
  assert.equal(normalizeProducts(rows,{mapping:detectMapping(rows),currency:"USD",autoDetect:true})[30].image,rows[30].image);
});

test("auto mapping handles alternate names per row without changing explicit mapping", () => {
  const rows=[{id:1,item:"PUBG",price:5},{id:2,games:"Free Fire",price:6}];
  assert.equal(normalizeProducts(rows,{mapping:detectMapping(rows),currency:"USD",autoDetect:true}).length,2);
});

test("explicit supplier currencies are preserved instead of relabelled", () => {
  const rows=[{id:1,name:"PUBG",price:"12,50 €"}];
  assert.equal(normalizeProducts(rows,{mapping:detectMapping(rows),currency:"USD"})[0].currency,"EUR");
});

test("skipped rows count toward total instead of implying missing pages", async () => {
  const result=await readSource({endpoint:"https://example.org/products",autoDetect:true,currency:"USD"},"",undefined,{
    jsonReader:async()=>({total:2,items:[{id:1,name:"PUBG",price:5},{id:2,name:"FF",price:null}]})
  });
  assert.equal(result.products.length,1);
  assert.equal(result.skippedCount,1);
});

test("currency conflicts fail safely and explicit manual names remain authoritative", () => {
  const rows=[{id:1,name:"PUBG",price:"5 EUR",currency:"USD"}];
  assert.throws(()=>normalizeProducts(rows,{mapping:detectMapping(rows),currency:"USD"}),/عملة/);
  const mixed=[{id:1,item:"PUBG",price:5},{id:2,games:"FF",price:6}];
  const result=normalizeProductsDetailed(mixed,{mapping:detectMapping(mixed),autoDetect:false,currency:"USD"});
  assert.equal(result.skippedCount,1);
});

test("worker refuses incomplete snapshots before applying any offers", async () => {
  const {createSupplierWorker}=await import("../server/supplier-worker.mjs");
  const source={id:"test",revision:1,syncEnabled:true,selectedIds:null};
  let applied=0,failed=0;
  const worker=createSupplierWorker({get:()=>source},{
    success:()=>{applied++;},failure:()=>{failed++;}
  },{reader:async()=>({products:[{externalId:"1",name:"PUBG",price:5}],skippedCount:1})});
  await assert.rejects(()=>worker.sync("test"),/آخر لقطة سليمة/);
  assert.equal(applied,0);
  assert.equal(failed,1);
});

test("pagination advances over malformed entries without repeating products", async () => {
  const {collectSourcePages}=await import("../server/connectors.mjs");
  const positions=[];
  const result=await collectSourcePages({
    endpoint:"https://example.org/products",
    pagination:{mode:"offset",parameter:"offset",sizeParameter:"limit",start:0,pageSize:2,maxPages:3,delayMs:0}
  },"",async source=>{
    const offset=Number(new URL(source.endpoint).searchParams.get("offset"));
    positions.push(offset);
    return offset===0 ? {products:[{externalId:"1"}],skippedCount:1,totalRows:2,total:3} :
      {products:[{externalId:"3"}],skippedCount:0,totalRows:1,total:3};
  },async()=>{});
  assert.deepEqual(positions,[0,2]);
  assert.equal(result.products.length,2);
  assert.equal(result.totalRows,3);
});

test("plain unfamiliar decimal quantities cannot silently become prices", () => {
  assert.throws(()=>detectMapping([{id:1,name:"PUBG",diamonds:12.5}]));
});

test("automatic detection resolves renamed product identifiers on different rows", () => {
  const rows=[{id:"p1",item:"PUBG",price:5},{sku:"p2",games:"FF",price:6}];
  const products=normalizeProducts(rows,{mapping:detectMapping(rows),autoDetect:true,currency:"USD"});
  assert.deepEqual(products.map(p=>p.externalId),["p1","p2"]);
});

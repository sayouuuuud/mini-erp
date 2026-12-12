export function supplierImageUrl(value, base) {
  if (typeof value !== "string" || !value.trim() || value.length > 2048) return undefined;
  try {
    const url = new URL(value, base);
    if (url.protocol !== "https:" || url.username || url.password ||
        [...url.searchParams.keys()].some(key =>
          /(?:token|secret|signature|credential|auth|api.?key|^sig$|^x-amz-|^x-goog-)/i.test(key)))
      return undefined;
    url.hash = "";
    return url.href;
  } catch {
    return undefined;
  }
}

function firstText(...values) {
  return values.find(value => typeof value === "string" && value.trim())?.trim();
}

export function gameMedia(record) {
  const gameImage = firstText(record?.image, record?.image_url, record?.imageUrl, record?.imageurl,
    record?.cover, record?.cover_url, record?.coverImage, record?.logo, record?.logo_url,
    record?.logoUrl, Array.isArray(record?.logoUrls) ? record.logoUrls[0] : undefined, record?.images?.[0]?.url, record?.images?.[0]);
  const gameDescription = firstText(record?.description, record?.desc, record?.about, record?.summary);
  return {
    ...(gameImage && { gameImage }),
    ...(gameDescription && { gameDescription: gameDescription.slice(0, 2000) }),
  };
}

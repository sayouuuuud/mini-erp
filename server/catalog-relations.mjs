const unsafe = new Set(["__proto__", "constructor", "prototype"]);
export function validateRelations(input = []) {
  if (!Array.isArray(input) || input.length > 2) throw new Error("ربط الأقسام والألعاب غير صالح.");
  const roles = new Set();
  return input.map(item => {
    if (!item || !["game", "section"].includes(item.role) || roles.has(item.role))
      throw new Error("حدد علاقة واحدة لكل لعبة أو قسم.");
    if (item.via && (item.via !== "game" || item.role !== "section" || !roles.has("game")))
      throw new Error("علاقة القسم باللعبة غير صالحة.");
    roles.add(item.role);
    const relation = { role: item.role, ...(item.via && { via: item.via }) };
    for (const field of ["parentItems", "parentId", "foreignKey", "name", "image", "description"]) {
      const path = item[field] ?? "";
      if (typeof path !== "string" || path.length > 200 ||
          path.split(".").some(part => unsafe.has(part)) || /[\r\n]/.test(path))
        throw new Error("مسار علاقة الكتالوج غير صالح.");
      if (["parentId", "foreignKey", "name"].includes(field) && !path)
        throw new Error("أكمل مفاتيح ربط اللعبة والقسم.");
      relation[field] = path;
    }
    return relation;
  });
}
export function joinCatalogRelations(payload, rows, input, { extractRows, fieldAt }) {
  const relations = validateRelations(input);
  if (!relations.length) return rows;
  const indexes = relations.map(relation => {
    const parents = extractRows(payload, relation.parentItems)?.rows;
    if (!parents) throw new Error("قائمة الألعاب أو الأقسام المقترحة غير موجودة.");
    const index = new Map();
    for (const parent of parents) {
      const id = fieldAt(parent, relation.parentId);
      if (!["string", "number"].includes(typeof id) || !String(id).trim() || index.has(String(id).trim()))
        throw new Error("معرفات قائمة الألعاب أو الأقسام ناقصة أو مكررة.");
      index.set(String(id).trim(), parent);
    }
    return index;
  });
  return rows.map(row => {
    if (!row || typeof row !== "object") return row;
    const next = { ...row };
    relations.forEach((relation, position) => {
      const child = relation.via === "game" ? next.$relationGame?.record : row;
      const key = fieldAt(child, relation.foreignKey);
      if (!["string", "number"].includes(typeof key)) throw new Error("معرّف الأب ناقص في باقة المورد.");
      const parent = indexes[position].get(String(key).trim());
      const name = parent && fieldAt(parent, relation.name);
      if (!parent || typeof name !== "string" || !name.trim())
        throw new Error("تعذر ربط الباقة بلعبتها أو قسمها.");
      const value = {
        record: parent, id: String(key).trim(), name: name.trim(),
        ...(relation.image && { image: fieldAt(parent, relation.image) }),
        ...(relation.description && { description: fieldAt(parent, relation.description) }),
      };
      next[relation.role === "game" ? "$relationGame" : "$relationSection"] = value;
    });
    return next;
  });
}

import { supabase } from "../../lib/supabase";
export async function sourceRequest(path: string, options: RequestInit = {}) {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session) throw new Error("سجّل الدخول أولًا.");
  const result = await fetch(`/api/sources${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${session.access_token}`,
    },
    cache: "no-store",
  });
  const data = await result.json();
  if (!result.ok)
    throw Object.assign(new Error(data.error || "تعذر إتمام الطلب."), { review: data.review, logs: data.logs });
  return data;
}

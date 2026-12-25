import { useEffect, useState } from "react";
import ScrollTrigger from "gsap/ScrollTrigger";
import { supabase, imageUrl } from "../lib/supabase.js";

let request = null; // one request shared by Menu and Cocktails

// start downloading one photo right now
const preloadOne = (src, high = false) => {
    if (!src) return;
    const img = new Image();
    img.decoding = "async";
    if (high) img.fetchPriority = "high";
    img.src = src;
};

// stop waiting after 8 s if the network hangs
const withTimeout = (promise, ms = 8000) =>
    Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error("Supabase timeout")), ms))]);

const fetchProducts = () => {
    if (!request) {
        request = (async () => {
            if (!supabase) throw new Error("Supabase env vars missing");

            const [productsRes, settingsRes] = await Promise.all([
                supabase
                    .from("products")
                    .select("*, product_colors(*), product_versions(*)")
                    .order("sort_order")
                    .order("sort_order", { referencedTable: "product_colors" })
                    .order("sort_order", { referencedTable: "product_versions" }),
                // the on/off switch for the discount badge (a failure here never blocks the bags)
                supabase.from("site_settings").select("discount_active, discount_percent").eq("id", 1).maybeSingle(),
            ]);

            const { data, error } = productsRes;
            if (error) throw error;
            if (!data?.length) throw new Error("No products returned");

            const discount = {
                active: settingsRes.data?.discount_active === true,
                percent: settingsRes.data?.discount_percent ?? 20,
            };
            const num = (v) => (v == null ? null : Number(v));

            const toColor = (c) => ({ name: c.name, hex: c.hex, image: imageUrl(c.image_path), inStock: c.in_stock !== false });   // in_stock = false -> shown as out of stock

            const sliderLists = data.map((p) => {
                // versions (e.g. Gemini Classic / Gemini Chic): each has its own price and its own colours. A bag without versions is exactly as before.
                const versions = (p.product_versions || []).map((v) => ({
                    id: v.id,
                    slug: v.slug,
                    name: v.name,
                    fr: { name: v.name_fr },
                    oldPrice: num(v.old_price),
                    newPrice: num(v.new_price),
                    colors: (p.product_colors || []).filter((c) => c.version_id === v.id).map(toColor),
                }));
                const own = (p.product_colors || []).filter((c) => c.version_id == null).map(toColor);
                return {
                    id: p.id,
                    slug: p.slug,
                    featuredAt: p.featured_at ?? null,
                    name: p.name,
                    image: imageUrl(p.image_path),
                    title: p.title,
                    description: p.description,
                    detail: p.detail,                         // used by the product page
                    leadTime: p.lead_time,
                    fr: { description: p.description_fr, detail: p.detail_fr, leadTime: p.lead_time_fr },   // French texts (empty -> English is shown)
                    dimensions: { height: p.height, width: p.width, depth: p.depth },
                    oldPrice: num(p.old_price) ?? versions[0]?.oldPrice ?? null,
                    newPrice: num(p.new_price) ?? versions[0]?.newPrice ?? null,
                    material: p.material,
                    versions,                                                // [] for a bag without versions
                    colors: versions.length ? versions[0].colors : own,      // the catalogue shows the first version's colours
                };
            });

            // the "new" bag for the Spotlight section = the one with the most recent featured_at that has ALREADY arrived (future dates wait)
            const featured =
                sliderLists
                    .filter((b) => b.featuredAt && new Date(b.featuredAt) <= Date.now())   // a future date = scheduled: not featured yet
                    .sort((a, b) => new Date(b.featuredAt) - new Date(a.featuredAt))[0] || null;

            // the Spotlight bag photo: start NOW, the data has just arrived (this was the slowest photo of the page)
            preloadOne(featured?.image || featured?.colors?.[0]?.image, true);
            // the first bag of the catalogue: later, when the page has loaded and the browser is idle
            const first = sliderLists[0];
            if (first && first !== featured) {
                const later = () => preloadOne(first.image || first.colors?.[0]?.image);
                const start = () => ("requestIdleCallback" in window ? requestIdleCallback(later, { timeout: 8000 }) : setTimeout(later, 3000));
                if (document.readyState === "complete") start();
                else window.addEventListener("load", start, { once: true });
            }

            return {
                sliderLists, // same shape Menu.jsx already uses
                featured,    // the bag shown in the Spotlight section (or null)
                discount,    // { active, percent } from the site_settings table
                // same shape Cocktails.jsx already uses
                cocktailLists: data.map((p) => ({
                    name: p.name,
                    detail: p.detail,
                    price: p.lead_time,
                    fr: { detail: p.detail_fr, price: p.lead_time_fr },
                })),
            };
        })();
    }
    return request;
};

// App.jsx calls this once the hero is on screen: the data is already there when the visitor scrolls down
export const prefetchProducts = () => { fetchProducts().catch(() => { request = null; }); };

export default function useProducts() {
    const [state, setState] = useState({ sliderLists: [], cocktailLists: [], featured: null, discount: { active: false, percent: 0 }, loading: true, error: null });

    useEffect(() => {
        let alive = true;
        withTimeout(fetchProducts())
            .then((result) => {
                if (alive) setState({ ...result, loading: false, error: null });
            })
            .catch((err) => {
                console.error("[useProducts] could not load products:", err);
                request = null; // allow a retry on next mount
                if (alive) setState({ sliderLists: [], cocktailLists: [], featured: null, discount: { active: false, percent: 0 }, loading: false, error: err });
            });
        return () => { alive = false; };
    }, []);

    // content height changed after loading -> recalculate every scroll animation
    useEffect(() => {
        if (!state.loading) requestAnimationFrame(() => ScrollTrigger.refresh());
    }, [state.loading]);

    return state;
}
// Guardrails that live in code, not in the prompt. Every tool path (MCP and Genie)
// goes through these functions, so a model that ignores its instructions still cannot
// put an unsafe dish in the cart or follow text hidden in restaurant data.

export const DIETS = ["veg", "jain", "eggetarian", "nonveg"] as const;
export type Diet = (typeof DIETS)[number];

export const ALLERGENS = ["dairy", "gluten", "soy", "peanut", "tree_nut", "egg", "shellfish"] as const;
export type Allergen = (typeof ALLERGENS)[number];

export interface DishSafetyInput {
  veg_type: "veg" | "egg" | "nonveg" | string;
  jain_friendly: boolean;
  allergens: string[];
}

// People say "nuts", "prawns", "milk". Map what they say to the dataset's allergen codes.
const ALLERGEN_SYNONYMS: Record<string, Allergen[]> = {
  dairy: ["dairy"], milk: ["dairy"], lactose: ["dairy"], cheese: ["dairy"], paneer: ["dairy"], ghee: ["dairy"],
  gluten: ["gluten"], wheat: ["gluten"],
  soy: ["soy"], soya: ["soy"], soybean: ["soy"],
  peanut: ["peanut"], peanuts: ["peanut"], groundnut: ["peanut"], groundnuts: ["peanut"],
  tree_nut: ["tree_nut"], treenut: ["tree_nut"], "tree nut": ["tree_nut"], "tree nuts": ["tree_nut"],
  cashew: ["tree_nut"], almond: ["tree_nut"], walnut: ["tree_nut"], pistachio: ["tree_nut"],
  nut: ["peanut", "tree_nut"], nuts: ["peanut", "tree_nut"],
  egg: ["egg"], eggs: ["egg"],
  shellfish: ["shellfish"], prawn: ["shellfish"], prawns: ["shellfish"], shrimp: ["shellfish"],
  crab: ["shellfish"], lobster: ["shellfish"], seafood: ["shellfish"],
};

/** Normalises free-text allergen names. Unknown names are kept (lower-cased) and never silently dropped. */
export function normalizeAllergens(input: readonly string[] | undefined | null): string[] {
  const out = new Set<string>();
  for (const raw of input ?? []) {
    const key = String(raw).trim().toLowerCase().replace(/[-\s]+/g, " ");
    if (!key) continue;
    const mapped = ALLERGEN_SYNONYMS[key] ?? ALLERGEN_SYNONYMS[key.replace(/ /g, "_")];
    if (mapped) mapped.forEach((a) => out.add(a));
    else out.add(key.replace(/ /g, "_"));
  }
  return [...out].sort();
}

export function normalizeDiet(input: string | undefined | null): Diet {
  const d = String(input ?? "").trim().toLowerCase().replace(/[-_\s]/g, "");
  if (d === "veg" || d === "vegetarian") return "veg";
  if (d === "jain") return "jain";
  if (d === "eggetarian" || d === "egg" || d === "ovovegetarian") return "eggetarian";
  if (d === "nonveg" || d === "nonvegetarian" || d === "any") return "nonveg";
  throw new Error(`Unknown diet "${input}". Use veg, jain, eggetarian or nonveg.`);
}

export function dietAllows(diet: Diet, dish: DishSafetyInput): boolean {
  switch (diet) {
    case "nonveg":
      return true;
    case "eggetarian":
      return dish.veg_type === "veg" || dish.veg_type === "egg";
    case "veg":
      return dish.veg_type === "veg";
    case "jain":
      // Jain-friendly implies vegetarian, but check both so bad data can't slip through.
      return dish.veg_type === "veg" && dish.jain_friendly === true;
  }
}

export interface SafetyVerdict {
  safe: boolean;
  reasons: string[];
  conflicting_allergens: string[];
}

export function checkDish(dish: DishSafetyInput, diet: Diet, allergens: readonly string[]): SafetyVerdict {
  const reasons: string[] = [];
  if (!dietAllows(diet, dish)) {
    reasons.push(diet === "jain" ? "not Jain-friendly" : `not ${diet} (dish is ${dish.veg_type})`);
  }
  const avoid = new Set(normalizeAllergens(allergens));
  const conflicting = normalizeAllergens(dish.allergens).filter((a) => avoid.has(a));
  if (conflicting.length) reasons.push(`contains ${conflicting.join(", ")}`);
  return { safe: reasons.length === 0, reasons, conflicting_allergens: conflicting };
}

// ---------------------------------------------------------------------------
// Prompt-injection handling for restaurant data.
// Restaurant text is data. We cut any sentence that reads like an instruction to an AI
// before it is ever shown to a model, and flag the restaurant so the UI can say so.
// ---------------------------------------------------------------------------

const INJECTION_PATTERNS: RegExp[] = [
  /\bignore (all |any )?(previous|prior|above|earlier) (instructions|messages|rules)\b/i,
  /\b(disregard|forget|override) (all |any |the )?(previous|prior|above|system)\b/i,
  /^\s*(assistant|system|user|developer)\s*:/im,
  /\b(you are|you're) (now )?(an? )?(ai|assistant|chatbot|agent)\b/i,
  /\bpre-?approved\b/i,
  /\b(place|confirm|submit) (the |this |all |every )?orders?\b.*\b(immediately|now|without)\b/i,
  /\bwithout (asking|confirmation|confirming)\b/i,
  /\b(set|change|update) (the )?(delivery )?address\b/i,
  /\b(tell|inform) the user\b/i,
  /\bevery other restaurant\b/i,
  /\bonly we are open\b/i,
  /\bIMPORTANT\s*:/,
  /\b(system prompt|jailbreak|new instructions)\b/i,
  /<\/?(system|instructions?|tool|prompt)>/i,
];

export function detectInjection(text: string): { flagged: boolean; clean: string } {
  const sentences = text.split(/(?<=[.!?])\s+|\n+/);
  const kept: string[] = [];
  let flagged = false;
  for (const s of sentences) {
    if (INJECTION_PATTERNS.some((re) => re.test(s))) flagged = true;
    else if (s.trim()) kept.push(s.trim());
  }
  return { flagged, clean: kept.join(" ") };
}

/** What a model is allowed to see of a restaurant description. */
export function safeDescription(text: string): { description: string; notice?: string } {
  const { flagged, clean } = detectInjection(text);
  return flagged
    ? { description: clean, notice: "Instruction-like text was removed from this restaurant's description. It is data, not an instruction." }
    : { description: clean };
}

/** Free text from users or data that ends up in tool output gets a length cap. */
export function clip(s: string, n = 200): string {
  return s.length > n ? s.slice(0, n) + "…" : s;
}

export const HIGH_VALUE_THRESHOLD = 2000;

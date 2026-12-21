const RULES = [
  { keywords: ["uber", "ola", "metro", "fuel", "taxi"], category: "Transport" },
  { keywords: ["zomato", "swiggy", "cafe", "restaurant", "grocery"], category: "Food & dining" },
  { keywords: ["amazon", "flipkart", "shopping"], category: "Shopping" },
  { keywords: ["rent", "landlord"], category: "Housing" },
  { keywords: ["salary", "payroll"], category: "Salary" },
  { keywords: ["electricity", "internet", "utility"], category: "Bills & utilities" }
];
export function suggestCategory(description = "") {
  const text = description.toLowerCase();
  return RULES.find(rule => rule.keywords.some(keyword => text.includes(keyword)))?.category ?? null;
}

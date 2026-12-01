const key = process.env.TOKENTOLL_KEY;
if (!key) {
  console.error("Missing TOKENTOLL_KEY environment variable");
  process.exit(1);
}
const model = process.env.MODEL || "gemini-2.5-flash";

console.log(`Sending request to TokenToll for model: ${model}...`);

try {
  const res = await fetch("http://localhost:3000/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      messages: [{ role: "user", content: "hello" }],
    }),
  });

  const data = await res.json();
  console.log("\nResponse Status:", res.status);
  console.log("\nResponse Body:\n", JSON.stringify(data, null, 2));
} catch (err) {
  console.error("Fetch failed:", err);
}

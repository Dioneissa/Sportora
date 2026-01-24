import express from "express";
import cors from "cors";
import fetch from "node-fetch";
import dotenv from "dotenv";

dotenv.config();

const app = express();
app.use(cors());
app.use(express.json());

app.post("/chat", async (req, res) => {
  try {
    const { message, domain } = req.body;

    const systemPrompt = `
Tu es Jàppalé IA, un assistant sénégalais intelligent.
Tu aides uniquement sur :
- cuisine sénégalaise
- études
- agriculture
- sport
Réponds clairement, en français simple, avec des explications détaillées.
Domaine actuel : ${domain}
`;

    const response = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${process.env.OPENAI_API_KEY}`
      },
      body: JSON.stringify({
        model: "gpt-4o-mini",
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: message }
        ]
      })
    });

    const data = await response.json();
    res.json({
  reply: data?.choices?.[0]?.message?.content || "Aucune réponse de l'IA"
});


  catch (error) {
  console.error(error);
  return res.status(500).json({ error: "Erreur serveur IA" });
}

  }
});

const PORT = process.env.PORT || 3000;

app.listen(PORT, () => {
  console.log("🚀 Jàppalé IA backend lancé sur le port " + PORT);
});


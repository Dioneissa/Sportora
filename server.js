const express = require("express");
const cors = require("cors");

const app = express();
app.use(cors());
app.use(express.json());

// Route test (OBLIGATOIRE)
app.get("/", (req, res) => {
  res.json({
    status: "OK",
    message: "Backend Jappalé opérationnel 🚀"
  });
});

// PORT Railway
const PORT = process.env.PORT || 8080;

app.listen(PORT, () => {
  console.log("Serveur démarré sur le port " + PORT);
});

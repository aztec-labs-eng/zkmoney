const express = require("express")
const request = require("request") // or axios, node-fetch, etc.
const cors = require("cors")

// rsync -av -e "ssh -i ~/.ssh/aws_pixie" ./node-router/ ubuntu@18.143.122.241:/home/ubuntu/node-router

const app = express()

// Use the CORS middleware to automatically set common CORS headers
// This will add e.g. 'Access-Control-Allow-Origin: *'
// app.use(cors());

app.use(
  cors({
    origin: "*", // or "*"
    methods: ["GET", "POST", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "Accept"],
    preflightContinue: true, // We'll handle the response ourselves
  }),
)

app.use((req, res, next) => {
  // This is needed for private network requests
  res.setHeader("Access-Control-Allow-Private-Network", "true")
  next()
})

app.options("*", (req, res) => {
  res.sendStatus(200)
})

app.all("*", (req, res) => {
  const actualPath = req.path.replace(/^\/node/, "")
  req.pipe(request("http://34.169.170.55:8080" + actualPath)).pipe(res)
})

// Start your Node server on port 8003
app.listen(8003, () => {
  console.log("Proxy server listening on port 8003")
})

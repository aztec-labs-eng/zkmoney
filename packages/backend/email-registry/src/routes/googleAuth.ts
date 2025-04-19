import express from "express"
import type { Request, Response, RequestHandler } from "express"
import dotenv from "dotenv"
// Import OAuth client
import { OAuth2Client } from "google-auth-library"

dotenv.config()

const router = express.Router()

interface TokenRequestBody {
  code: string;
  redirect_uri?: string;
}

// Debug environment variables
console.log("Google OAuth config check:");
console.log(`- Client ID set: ${Boolean(process.env.GOOGLE_CLIENT_ID)}`);
console.log(`- Client Secret set: ${Boolean(process.env.GOOGLE_CLIENT_SECRET)}`);
console.log(`- Redirect URI: ${process.env.GOOGLE_REDIRECT_URI || "not set (using default)"}`);

const GOOGLE_CLIENT_ID = "1034085538051-hlu3dd6l0gguos52pjjkns2h0rjothqi.apps.googleusercontent.com"
const GOOGLE_CLIENT_SECRET = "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"
const GOOGLE_REDIRECT_URIS = [
  "http://localhost:5173/",
  "http://localhost:5173/email_payments",
  "http://localhost:5173/email_payments?tab=claim",
  "http://localhost:5173/settings?tab=general",
  "http://localhost:5173/settings",
  "http://localhost:5173/settings/",
  "http://localhost:5173/transactions",
  "http://localhost:5173/transactions/",
  "http://localhost:5173/apps",
  "http://localhost:5173/apps/",
  "http://localhost:5173/addressbook",
  "http://localhost:5173/addressbook/",
  "http://localhost:5173/note_discovery",
  "http://localhost:5173/note_discovery/",
  "http://localhost:5173/getinfo",
  "http://localhost:5173/getinfo/"
];

// Initialize the OAuth client
const googleAuthClient = (redirectUri: string) => {
  try {
    const clientId = GOOGLE_CLIENT_ID;
    const clientSecret = GOOGLE_CLIENT_SECRET;
    
    if (!clientId || !clientSecret) {
      console.error("Missing OAuth credentials in environment variables");
      return null;
    }
    
    // More flexible check for redirect URIs
    // For development, accept any URI starting with our base URL
    const isLocalDev = redirectUri.startsWith('http://localhost:5173/');
    const isAllowedUri = GOOGLE_REDIRECT_URIS.includes(redirectUri);
    
    if (!isLocalDev && !isAllowedUri) {
      console.error("Invalid redirect URI:", redirectUri);
      console.error("Redirect URI must be in allowed list or start with http://localhost:5173/");
      return null;
    }
    console.log("Redirect URI:", redirectUri);
    
    return new OAuth2Client(clientId, clientSecret, redirectUri);
  } catch (error) {
    console.error("Failed to initialize OAuth client:", error)
    return null
  }
}

// Handle token exchange
const tokenHandler: RequestHandler = async (req, res, next) => {
  try {
    const { code, redirect_uri } = req.body as TokenRequestBody & { redirect_uri?: string };
    if (!code) {
      res.status(400).json({ error: "Code is required" });
      return;
    }

    // Use the provided redirect URI or default to the first one
    const redirectUri = redirect_uri || GOOGLE_REDIRECT_URIS[0];
    console.log("Using redirect URI:", redirectUri);
    
    const oAuth2Client = googleAuthClient(redirectUri);
    if (!oAuth2Client) {
      res.status(500).json({ error: "OAuth client initialization failed" })
      return
    }
    
    // Exchange the code for tokens
    console.log("Calling getToken...");
    const { tokens } = await oAuth2Client.getToken(code)
    console.log("Tokens received successfully");
    
    // Return the tokens to the client
    res.json({ success: true, tokens })
  } catch (error) {
    console.error("Google OAuth error:", error)
    res.status(500).json({ 
      error: "Failed to process Google authentication",
      message: error instanceof Error ? error.message : "Unknown error"
    })
  }
}

// Routes
router.post("/token", tokenHandler)

export default router 
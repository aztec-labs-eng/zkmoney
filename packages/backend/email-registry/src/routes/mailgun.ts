import FormData from "form-data" // form-data v4.0.1
import Mailgun from "mailgun.js" // mailgun.js v11.1.0
import dotenv from "dotenv"
import express, { type Router, type RequestHandler } from "express"

dotenv.config()

const router: Router = express.Router()

const sendPaylinkEmail: RequestHandler = async (req, res, next) => {
  const { email, paylink } = req.body

  if (!email || !paylink) {
    res.status(400).json({ error: "Email and paylink are required" })
    return
  }

  console.log("Sending email to:", email)
  console.log("Paylink URL:", paylink)

  const mailgun = new Mailgun(FormData)
  const mg = mailgun.client({
    username: "Obsidion",
    key: process.env.MAILGUN_API_KEY || "API_KEY",
    // When you have an EU-domain, you must specify the endpoint:
    // url: "https://api.eu.mailgun.net"
  })

  try {
    const data = await mg.messages.create("sandboxf9997f0487a9414eb6bba3b0b93ba599.mailgun.org", {
      from: "Mailgun Sandbox <postmaster@sandboxf9997f0487a9414eb6bba3b0b93ba599.mailgun.org>",
      to: [email],
      subject: "Obsidion Paylink",
      text: `Hello! 
            You have a new paylink! 
            ${paylink} 
            Please claim this in the obsidion wallet app!`,
      html: `<!DOCTYPE html>
             <html>
             <head>
               <meta charset="UTF-8">
               <meta name="viewport" content="width=device-width, initial-scale=1.0">
               <title>Obsidion Paylink</title>
             </head>
             <body style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
               <h2 style="color: #333;">Hello!</h2>
               <p style="color: #666; line-height: 1.6;">You have a new paylink!</p>
               <div style="text-align: center; margin: 30px 0;">
                 <a href="${paylink}" 
                    style="display: inline-block; background-color: #007bff; color: white; padding: 12px 24px; text-decoration: none; border-radius: 5px; font-weight: bold;"
                    target="_blank">
                   Click here to open your Obsidion paylink
                 </a>
               </div>
               <p style="color: #666; line-height: 1.6;">Please claim this in the obsidion wallet app!</p>
               <hr style="border: none; border-top: 1px solid #eee; margin: 30px 0;">
               <p style="color: #999; font-size: 12px;">
                 If the button doesn't work, copy and paste this link: <br>
                 <a href="${paylink}" style="color: #007bff; word-break: break-all;">${paylink}</a>
               </p>
             </body>
             </html>`,
    })

    console.log("Email sent successfully:", data)
    res.status(200).json({ success: true, message: "Email sent successfully", data })
  } catch (error) {
    console.error("Error sending email:", error)
    res.status(500).json({ error: "Failed to send email", details: error })
  }
}

router.post("/send-paylink", sendPaylinkEmail)

export default router

# 📝 Notes

Jun 5, 2026

## Meeting Jun 5, 2026 at 18:56 AWST

Meeting records [Transcript](https://docs.google.com/document/d/1ye2sGunc_JUlPtAw1k3w7WhdgJOwS7q1ojvYLQSfO_Q/edit?usp=drive_web&tab=t.gwbphtz99b8a) 

### Summary

Technical discussions explored stealth deposit specifications and concluded with a manual migration strategy for rollup versions.

**Stealth Deposit Protocol Review**  
Participants examined stealth deposit security trade-offs regarding spending keys. Real-time authorization requests were deemed infeasible due to client-side simulation constraints.

**Account Registry and Migration**  
Proposals for a general-purpose account registry on Layer 1 were discussed to assist with rollup version management. Developers determined that embedding versioning in deposit contracts is safer.

**Finalized Migration Path Decision**  
Consensus favored manual user migration over unsafe automated alternatives. This approach avoids security risks associated with complex architectural changes during version transitions.

*Rate this Summary:* [Helpful](https://google.qualtrics.com/jfe/form/SV_4YkxrBAaiTVqYCi?isGoogler=false&isHelpful=true) or [Not Helpful](https://google.qualtrics.com/jfe/form/SV_4YkxrBAaiTVqYCi?isGoogler=false&isHelpful=false)

### Decisions

## ALIGNED

* **General purpose L1 account registry adopted** The system will implement a general-purpose account registry on L1 using a stable identifier to map user entries, enabling future tag renaming.

* **Rollup migration strategy with versioning** User entries will incorporate a rollup version, and the system will accept deposit downtime for non-migrated users as the preferred solution over insecure key alternatives.

We've **updated the Decisions section** using your feedback.

Let us know what you think: [Helpful](https://google.qualtrics.com/jfe/form/SV_5p6FWBVWvynleNU?isGoogler=no&isHelpful=yes) or [Not Helpful](https://google.qualtrics.com/jfe/form/SV_5p6FWBVWvynleNU?isGoogler=no&isHelpful=no)

### Next steps

- [ ] \[Michael Elliot\] Research account registry: Investigate the implementation details and potential security implications of using a stable identifier in the account registry to allow tag renaming.

- [ ] \[Michael Elliot\] Contact Gregory: Attempt to persuade Gregory to implement an arbitrary callback during execution to improve the user experience.

### Details

* **Technical Setup and Initial Discussion**: Alvaro Rodriguez Villalba and Michael Elliot discussed ongoing technical difficulties with hardware and software, specifically noting issues with camera detection on their Linux desktop environments. They briefly compared their experiences using Linux and Windows, with both expressing a preference for Linux and noting the performance of Proton for gaming.

* **Stealth Deposit Specification Review**: Michael Elliot expressed appreciation for the stealth deposit specification authored by Alvaro Rodriguez Villalba and Ila. The pair discussed the shift toward requiring a K1 signature to claim a note, which serves to decouple the L2 address from the message hash. Alvaro Rodriguez Villalba explained that while technically feasible, changing to a stealth address creates a "spending key" from the master key, which introduces security trade-offs compared to using a primary spending key.

* **Lazy Claiming vs. Lazy Signing**: Michael Elliot inquired about the potential to use a batch signature approach for claiming and spending deposits. Alvaro Rodriguez Villalba clarified that while the system supports "lazy claiming," it does not support "lazy signing." Because signatures must be pre-generated and stored in the Pixie (client-side) database before transaction simulation, there is no mechanism for real-time communication to request signatures during the spending process.

* **"Orwit" Authorization Logic**: The discussion transitioned to whether the claiming process could utilize "orwit" (authorization) signatures, similar to those used by account contracts. Alvaro Rodriguez Villalba explained that "orwit" logic is strictly coupled to the specific account contract and verified by that contract. Therefore, it cannot be easily generalized for token portals to verify signatures without creating security vulnerabilities or architectural conflicts.

* **Pixie Simulation and Verification Challenges**: The participants analyzed why token portals cannot currently verify "orwit" signatures. Alvaro Rodriguez Villalba detailed that the Pixie simulation environment works by replacing real account contracts with mock versions that return "true" for verifications until actual signatures are available. Since token contracts lack this dynamic contract-replacement mechanism during simulation, they cannot verify signatures that are not yet present.

* **Client-Side Simulation Constraints**: Michael Elliot considered whether the client could preemptively sign deposits to avoid the need for real-time authorization requests. Alvaro Rodriguez Villalba argued that this approach requires predicting future token execution, which is an anti-pattern. Because the token's logic for selecting specific notes to spend is complex, attempting to replicate this logic in TypeScript (the client) to predict signatures results in a "brittle" implementation that duplicates contract logic.

* **Pixie Interface Limitations**: The pair discussed the limitations of the current Pixie interface, which expects all necessary data up-front rather than supporting "just-in-time" communication. Michael Elliot suggested exploring an arbitrary oracle callback, but Alvaro Rodriguez Villalba noted that such a mechanism does not currently exist and would be difficult to implement within the existing architecture.

* **Account Registry and Stable Identifiers**: Michael Elliot proposed implementing a general-purpose account registry on L1 that uses a stable identifier as a primary key. This design would map to user entries and allow for renaming tags, providing a useful layer of indirection. Alvaro Rodriguez Villalba agreed this approach is feasible and noted it could assist in managing rollup versions, allowing the system to reject deposits to portals associated with incorrect versions.

* **Fund Migration and Versioning Strategies**: The participants evaluated options for handling funds during rollup version migrations. They considered either using stealth addresses or embedding the rollup version in the deposit contract to reject mismatched portals. Alvaro Rodriguez Villalba explained that using stealth addresses poses security risks regarding key usage, and concluded that embedding the version in the deposit contract is the safer, preferred solution.

* **Migration Risks and Security Considerations**: Michael Elliot asked if funds could be redirected during migrations, but Alvaro Rodriguez Villalba clarified that this is technically difficult without exposing new recipient addresses or compromising the stealth address security model. They agreed that non-interactive migrations are risky because it is difficult to prove that the new system maintains the same security parameters as the old one.

* **Final Consensus on Migration Path**: The meeting concluded with a consensus that requiring users to manually migrate their accounts is the most viable path. While this requires a period of downtime where deposits to non-migrated users will fail, the participants agreed it is a necessary compromise to avoid the security risks of "unsafe" in-memory keys or complex, unproven architectural changes like arbitrary callbacks. Alvaro Rodriguez Villalba confirmed the plan to proceed with this design, noting that the client application would prompt users to migrate their accounts to resolve any resulting downtime.

*You should review Gemini's notes to make sure they're accurate. [Get tips and learn how Gemini takes notes](https://support.google.com/meet/answer/14754931)*

*How is the quality of **these specific notes?** [Take a short survey](https://google.qualtrics.com/jfe/form/SV_9vK3UZEaIQKKE7A?confid=0txC3rzB0LuOzyOEbGqADxIOOAIIigIgABgECA&detailid=standard&screenshot=false) to let us know your feedback, including how helpful the notes were for your needs.*

# 📖 Transcript

Jun 5, 2026

## Meeting Jun 5, 2026 at 18:56 AWST \- Transcript

### 00:00:00

   
**Alvaro Rodriguez Villalba:** Hello. I don't know why.  
**Michael Elliot:** Hey mate, how you  
**Alvaro Rodriguez Villalba:** One second.  
**Michael Elliot:** going?  
**Alvaro Rodriguez Villalba:** Output headphones. Now I hear you. Let me unplug.  
**Michael Elliot:** Hey mate, how you going?  
**Alvaro Rodriguez Villalba:** Let's see. Play it again. No, I think I still don't have camera. f\*\*\*\*\*\* way. It's always like  
**Michael Elliot:** classic intro to the call every time.  
**Alvaro Rodriguez Villalba:** this.  
**Michael Elliot:** Well, I just have my camera always on, dedicated camera, so nothing ever goes wrong.  
**Alvaro Rodriguez Villalba:** No, I I do have like a dedicated camera, but sometimes the OS doesn't pick it up at the startup and then I need to reboot for the OS to pick it up.  
**Michael Elliot:** Are you on Linux by any chance or is it I think I  
**Alvaro Rodriguez Villalba:** Linux. Yeah. Yeah. This is a Linux special.  
**Michael Elliot:** know the reason why  
**Alvaro Rodriguez Villalba:** Oh yeah, yeah, I know. This also happened on the like so it's multiple distros.  
   
 

### 00:01:59

   
**Michael Elliot:** right yeah I went  
**Alvaro Rodriguez Villalba:** It's like I'm now on Fredora and it's the same.  
**Michael Elliot:** through that journey and I yeah I just settled on Mac OS I don't get the  
**Alvaro Rodriguez Villalba:** Yeah,  
**Michael Elliot:** full hey  
**Alvaro Rodriguez Villalba:** but I use my desktop computer that I also use for gaming as we do a good for work because it's just better than have a laptop with a KVM and I used to have that setup and it was horrible.  
**Michael Elliot:** Are you using Windows or using um like Linux for  
**Alvaro Rodriguez Villalba:** So I just use my desktop.  
**Michael Elliot:** gaming?  
**Alvaro Rodriguez Villalba:** I currently use more Linux for gaming.  
**Michael Elliot:** That's and that's like race editor,  
**Alvaro Rodriguez Villalba:** Yeah.  
**Michael Elliot:** right?  
**Alvaro Rodriguez Villalba:** Uh yeah, Proton is kind of that. Yeah, it's like a translation layer also, but it is not like for CPU instructions. It is like um win32 a API calls, right? Like it's more a little bit more higher level.  
**Michael Elliot:** That's I'm so happy that it's doing like it's so performant and it's, you know,  
   
 

### 00:02:53

   
**Alvaro Rodriguez Villalba:** Yeah.  
**Michael Elliot:** pretty much like overtaking Windows as a dominant gaming platform and Steam's embracing it.  
**Alvaro Rodriguez Villalba:** Yeah. Because Windows is s\*\*\*.  
**Michael Elliot:** Oh man.  
**Alvaro Rodriguez Villalba:** I I have a I have a living room PC and I I installed Windows on it and Basite gaming destroy just for for like living room PC.  
**Michael Elliot:** Yeah.  
**Alvaro Rodriguez Villalba:** It's easy to use a a controller for and stuff.  
**Michael Elliot:** Yeah.  
**Alvaro Rodriguez Villalba:** And I think I only played once on Windows until the first Windows update happened and I couldn't do it with  
**Michael Elliot:** Oh god, man.  
**Alvaro Rodriguez Villalba:** the controller.  
**Michael Elliot:** It's the worst f\*\*\*\*\*\* operating like I I think Windows 7 was the last one I um I actually used because beyond that just went downhill so so fast. Just horrible experience.  
**Alvaro Rodriguez Villalba:** Yeah,  
**Michael Elliot:** All of it. It's just s\*\*\*.  
**Alvaro Rodriguez Villalba:** pretty bad. So, I'm moving away from it.  
**Michael Elliot:** So I'm  
**Alvaro Rodriguez Villalba:** But my webcam, well, it's not perfect  
**Michael Elliot:** hoping that one day there'll be like you know everyone kind of jokes about this is the year for Linux like that you  
   
 

### 00:03:34

   
**Alvaro Rodriguez Villalba:** yet.  
**Michael Elliot:** know anything goes mainstream on desktops but the fact that your web is working is  
**Alvaro Rodriguez Villalba:** Yeah, it's always the main  
**Michael Elliot:** evident that we're not quite there yet but anyways um maybe now with AI that you can you know I don't know rewrite the entire Linux code base in Rust.  
**Alvaro Rodriguez Villalba:** Maybe I don't know. Oh no, there's a lot of contention about that in the Linux kernel space. I think because some people are trying to write like Ras kernel modules and some people are not  
**Michael Elliot:** I can imagine. Holy s\*\*\*, what a time to be alive.  
**Alvaro Rodriguez Villalba:** happy.  
**Michael Elliot:** Um, anyway, thanks for jumping on the call, mate. I appreciate your time. I just wanted to quickly um grab the stealth deposit spec. Um, and by the way, awesome write up on the on the specs. Really, really nice. I'm kind of um it's it's very impressive. I'm a little bit ashamed that we have it.  
**Alvaro Rodriguez Villalba:** Thanks.  
   
 

### 00:04:28

   
**Michael Elliot:** I want to try to get our quality up to the quality um that you and Ila have because it's really good and um yeah, so I read through it. It's really good. Got a good understanding of the concepts and couple of thoughts and maybe like possibly um Okay. So yeah.  
**Alvaro Rodriguez Villalba:** Mhm.  
**Michael Elliot:** My understanding is that the um having the K1 signature um now be the requirement to to claim the note um like that's that's brilliant like that that means that we don't bake in the L2 address to the message hash. Is that more or less the  
**Alvaro Rodriguez Villalba:** Yes, brother.  
**Michael Elliot:** case?  
**Alvaro Rodriguez Villalba:** So, I was on a call on a call with with NL yesterday. So, the problem with that, we could do it. We could do it. It's totally like engineering wise it's feasible but it is not  
**Michael Elliot:** Yeah.  
**Alvaro Rodriguez Villalba:** ideal in the security side because when you think about it if if you have a recipient hash that's committing to to your L2 address and your L2 address is committing to using your R1 key so your spending key for spending right the the one that is um basically requiring R1 signatures from the from the device that is the spending key.  
   
 

### 00:05:43

   
**Alvaro Rodriguez Villalba:** Whereas if we change to a stealth address for claiming then the stealth address master key which is derived from the master key of that we use for Aztec like the do you call them secret master private key or something like that you call  
**Michael Elliot:** Yeah,  
**Alvaro Rodriguez Villalba:** it the the one that just yeah that one becomes a spending key not just a  
**Michael Elliot:** nothing.  
**Alvaro Rodriguez Villalba:** viewing key because the deposit is associated with that one. So conceptually now you have spending keys that are not as safe and the problem is compounded because if you do lazy claiming basically those notes that are spendable with not your spending key with something else are part of your balance. They are not even like there for a short time until you claim them. They are there probably even until you withdraw in the case that you don't spend them. So it is more of a conceptual problem where basically if we use to address we are always using the spending key whereas if we use a stealth address then uh the the stealth address becomes a kind of spending key for half of your nodes.  
   
 

### 00:07:00

   
**Michael Elliot:** because it's not bound to the L2 address anymore because it was such a  
**Alvaro Rodriguez Villalba:** Exactly. Exactly. Because the only thing that binds to your spending key is the  
**Michael Elliot:** nice when I really yeah when I like try to conceptualize this and understand and also I mean  
**Alvaro Rodriguez Villalba:** address.  
**Michael Elliot:** it could have been an R1 key, right? Because I I was thinking like the fact that we have lazy claiming now would have meant that it wouldn't even needed to have like an actual interaction up until the user wanted to spend it. And then you could even use that like um so you know the um the batch um orwit signing approach um like that that would be part of that now. So you could a single R1 signature that would be enrolled um over over all the different widths um needed in that one  
**Alvaro Rodriguez Villalba:** Um, not exactly because if it's lazy claiming,  
**Michael Elliot:** go.  
**Alvaro Rodriguez Villalba:** it is lacy claiming but not lazy signing. So when you see the deposit in order to make it lazy claimable let's say you have to pre-generate the signature there is  
   
 

### 00:08:03

   
**Michael Elliot:** But wouldn't it wouldn't it be at the time that you spend  
**Alvaro Rodriguez Villalba:** no realtime communication when you spend it so you have basically to store in your py the  
**Michael Elliot:** it  
**Alvaro Rodriguez Villalba:** signal for spending it so that when you are simulating and you figure out during simulation that you need to spend that claim that that deposit H the signature is already available. This is not a problem with the M2 address because we don't require any signature there. So we can just store hey there is a note here for this address. No problem. Uh but if you require a signature to spend a deposit, you need to pre-generate the signature and notify it locally. You need to store it in the Pixie in the in something called like the capsules database is something like that. But basically you need to do it ahead of time because when when imagine that you are the token and you are saying okay transfer to me to Michael uh $10 and I don't have any notes.  
   
 

### 00:09:02

   
**Alvaro Rodriguez Villalba:** Uh so I I go to my unclaimed deposits and I see that there is an unclaimed deposit there. So what can I do now? In order for me to claim that I need a signature but I cannot stop execution and ask hey give me a signature please. So what I do instead is if I have the signature already stored, I can just fetch it and prove it and continue  
**Michael Elliot:** Well, I think I think there might just to clarify because I think maybe there is a solution for this.  
**Alvaro Rodriguez Villalba:** without  
**Michael Elliot:** um in London. Were you there when I when I was chatting with um with Gregoro and and Nico about this batched orbit signatures thing? So, you know what I mean by like the fact that you can do one signature that would include claiming and  
**Alvaro Rodriguez Villalba:** Yeah,  
**Michael Elliot:** spending because that would solve this because then  
**Alvaro Rodriguez Villalba:** going to go briefly uh talk me about that.  
**Michael Elliot:** you would um yeah that would solve this because you'd have the the claiming um use the same pattern where you can include mult like one signature over multiple orwits even if the orwits aren't aren't consumed.  
   
 

### 00:10:05

   
**Michael Elliot:** It's just there because you need because you wanted to do one signature.  
**Alvaro Rodriguez Villalba:** I don't know if we can move that because there there is not a perfect parallel there. It's one thing or which is related with account contract and the account contract is swapped by the pixie. Uh when you do a simulation or gathering what needs to be signed, the pixie replaces your account contract with a fake one. Well, not a pixie sticks, somebody in that chain. So there is not a perfect parallelism there. of which is not the same as not signatures or deposits. Uh there might be some kind of solution there but I I don't I cannot tell you that that will work.  
**Michael Elliot:** Interesting.  
**Alvaro Rodriguez Villalba:** That might not work.  
**Michael Elliot:** Uh, so you're saying this isn't actually technically an orwit.  
**Alvaro Rodriguez Villalba:** No, no, it's not.  
**Michael Elliot:** That's why we make it an orwit.  
**Alvaro Rodriguez Villalba:** No, no, no, no. Not with is related to a given account contract  
   
 

### 00:10:57

   
**Michael Elliot:** Could we make it an orwit?  
**Alvaro Rodriguez Villalba:** always?  
**Michael Elliot:** So if you know how the transaction signature ended up becoming an orwit to make it like,  
**Alvaro Rodriguez Villalba:** No,  
**Michael Elliot:** you know,  
**Alvaro Rodriguez Villalba:** because there is no link between your contract and the stealth key at least currently. I don't know if we could make but of  
**Michael Elliot:** But what if it was general purpose?  
**Alvaro Rodriguez Villalba:** which  
**Michael Elliot:** So like you know the scheme was that you have bit one. Um this is big enough orbit one orbit two orbit three right but this can be general purpose like this can literally be yeah general purpose. Um and then the idea is that as long as this exists in this like sign payload um then it doesn't matter and this can also be reused for the or themselves. So it's  
**Alvaro Rodriguez Villalba:** but who is ver but but think a bit about who is verifying those.  
**Michael Elliot:** okay.  
**Alvaro Rodriguez Villalba:** So with one, two, three are verified by the account contract, right? So he's interested on that being correct.  
   
 

### 00:11:56

   
**Alvaro Rodriguez Villalba:** General purpose,  
**Michael Elliot:** Yes.  
**Alvaro Rodriguez Villalba:** the token is interested on that being correct.  
**Michael Elliot:** Yes.  
**Alvaro Rodriguez Villalba:** So it cannot trust any account contract that is verifying and and saying trust me. So if if you do this batch outwit the the account contract is verifying for himself for his own interest.  
**Michael Elliot:** Yeah. Well, it would ignore this. It would the account contract would just use this when it said spending the  
**Alvaro Rodriguez Villalba:** Yes, but but me as a token I cannot trust any account contract to verify any signature.  
**Michael Elliot:** note.  
**Alvaro Rodriguez Villalba:** I need to verify it myself or otherwise you could use a different account contract and just lie to me.  
**Michael Elliot:** Oh,  
**Alvaro Rodriguez Villalba:** So  
**Michael Elliot:** so you're saying that this this verification logic Well, I thought I thought that the account contract reached out to the the account contract reached out to  
**Alvaro Rodriguez Villalba:** over  
**Michael Elliot:** the to the account itself. So, sorry that the token reached out to the account contract to see if it's if it's verified.  
   
 

### 00:12:45

   
**Michael Elliot:** So, the account  
**Alvaro Rodriguez Villalba:** but all only because the account contract is interested in that.  
**Michael Elliot:** contract  
**Alvaro Rodriguez Villalba:** So hwit is authorization. It's like saying, "Hey, account contract, did you are you okay with me doing this in behalf of you?" So really, the the one that is interested in that is the account contract. The token doesn't care. It's like,  
**Michael Elliot:** Yeah. Yeah.  
**Alvaro Rodriguez Villalba:** "Okay,  
**Michael Elliot:** This this logic would be in the account contract,  
**Alvaro Rodriguez Villalba:** yeah." Exactly.  
**Michael Elliot:** right? Or like the ver the ver the equivalent to verify. So  
**Alvaro Rodriguez Villalba:** But but claiming a deposit and having a good signature for it is not related to any  
**Michael Elliot:** like  
**Alvaro Rodriguez Villalba:** given account contract because there is no well to others that you know what I trying to convey  
**Michael Elliot:** Oh yeah. So yeah, but it could be arbitrary like you can but it can be the idea I think would be arbitrary so that it's like you could  
   
 

### 00:13:24

   
**Alvaro Rodriguez Villalba:** there.  
**Michael Elliot:** claim it to any L2 address but the idea is that it's bound to a particular R1 address and that's why it'll work in so like this would be the this would be like the account verification like the account note claiming and correct me if I'm wrong here I think this should and then you've got the actual like um the portal logic that does the portal  
**Alvaro Rodriguez Villalba:** Yeah, but how do I how do I know that the contract is actually verifying that that stealth address signature me as a token? I I don't know. The only way I I can be convinced is by by seeing the signature because I I don't know if your account  
**Michael Elliot:** Oh yeah, that's the portal is the token here,  
**Alvaro Rodriguez Villalba:** already is trusty.  
**Michael Elliot:** right?  
**Alvaro Rodriguez Villalba:** Yeah. Yeah,  
**Michael Elliot:** So, so yeah,  
**Alvaro Rodriguez Villalba:** it's the same exactly and if you  
**Michael Elliot:** this logic would have to be baked into the uh token portal.  
**Alvaro Rodriguez Villalba:** bake it in, you cannot use outwits.  
   
 

### 00:14:24

   
**Alvaro Rodriguez Villalba:** Outlets are for account contracts.  
**Michael Elliot:** Yep.  
**Alvaro Rodriguez Villalba:** It's for actions that the account contract makes. But here the token, what is saying is whoever is spend is doing this private interaction has permission to spend this deposit that it is not tied to any account contract. I don't know for whom this is if we if we do the self addressing the  
**Michael Elliot:** But this I thought this could be arbitrary like this could be this can this implementation of like what's acceptable to mint  
**Alvaro Rodriguez Villalba:** deposit.  
**Michael Elliot:** a to mint an actual note is up to the token portal itself.  
**Alvaro Rodriguez Villalba:** Mhm.  
**Michael Elliot:** So we we could have it accept this general purpose.  
**Alvaro Rodriguez Villalba:** Yeah.  
**Michael Elliot:** We could have it accept this. Um, and it would it would like literally be yeah, it would be like this. And that that would be valid because you've got the because the note itself would be bound to this I guess we'll call it like uh one owner or like whatever that is, right? And  
   
 

### 00:15:16

   
**Alvaro Rodriguez Villalba:** Yeah, but then you're verifying all in the token portal and the problem with that is that that doesn't fly.  
**Michael Elliot:** then  
**Alvaro Rodriguez Villalba:** The problem is that we we are doing some tricks in the basically okay of which have many tricks related to swapping the account contract in real time and things that don't fly in the regular case and they are very very specific. So you cannot verify oddweights in a token portal because in order for that okay in order for oddweights to work what it does is that when is when it is simulating and doesn't have the signature it is replacing your account contract with a fake one that doesn't verify the signature.  
**Michael Elliot:** I just pretend it's  
**Alvaro Rodriguez Villalba:** Exactly. It always returns true.  
**Michael Elliot:** true.  
**Alvaro Rodriguez Villalba:** So and that is done by the by the pixie itself. So in order for us to be able to simulate without the signatures or only sign after we would need to be replacing the token contract with a mock one that doesn't require the signatures and that wouldn't be a minable transaction obviously and then um and then when we are doing like the final uh wen put the real one back  
   
 

### 00:16:28

   
**Michael Elliot:** Oh, I think I understand.  
**Alvaro Rodriguez Villalba:** there.  
**Michael Elliot:** You're saying the ore are tied are pretty tightly coupled to an actual  
**Alvaro Rodriguez Villalba:** Exactly.  
**Michael Elliot:** account.  
**Alvaro Rodriguez Villalba:** All are related to a com contract and have systems that are aware that the contract  
**Michael Elliot:** Oh, I think I realized sorry. Okay. So I'm saying I'm saying orwit, right?  
**Alvaro Rodriguez Villalba:** verify  
**Michael Elliot:** But what I really mean is the orwit data itself. It's not actually an orwit, but it's the structure of an orwit that will allow it to work down here. But this is never like in the token portal. This is never sent to the account. It just happens to be the exact same uh the exact same like data  
**Alvaro Rodriguez Villalba:** Yeah,  
**Michael Elliot:** structure.  
**Alvaro Rodriguez Villalba:** but same problem will happen right when you try to simulate first the signature is not there and the token fails execution.  
**Michael Elliot:** But so my understanding is this can be like an arbitrary verify function, right?  
**Alvaro Rodriguez Villalba:** Absolutely.  
**Michael Elliot:** Like it doesn't matter what the that's that's how it works,  
   
 

### 00:17:17

   
**Alvaro Rodriguez Villalba:** Absolutely. Yeah. Yeah. So you simulate because you want to do you want to know what the transaction will do but the  
**Michael Elliot:** right?  
**Alvaro Rodriguez Villalba:** signatures doesn't exist because you have not pre-generated them. So now the token has constraints that say okay this signature must verify but there is there is no signature to verify. So I would error this works in outwits because the during simulation the account contract is not the account contract it's replaced by a fake one. So the only way to make it work in the token would be during simulation to replace it with a fake one  
**Michael Elliot:** So, how how does it how do you normally claim uh a token  
**Alvaro Rodriguez Villalba:** basically by  
**Michael Elliot:** then?  
**Alvaro Rodriguez Villalba:** generating the the signature just in time. Yeah. Before simulation.  
**Michael Elliot:** No, I mean like in the current Yeah.  
**Alvaro Rodriguez Villalba:** Yeah.  
**Michael Elliot:** So, in the current case, regardless of stealth deposits, forgetting stealth deposits entirely the  
   
 

### 00:18:12

   
**Alvaro Rodriguez Villalba:** Because you don't verify any signature. Uh or you mean like you already know the address  
**Michael Elliot:** pre-image. That's why because you already know the pre-image. That's enough to claim  
**Alvaro Rodriguez Villalba:** that should receive it.  
**Michael Elliot:** it.  
**Alvaro Rodriguez Villalba:** So you don't care. You you don't need any signature. You just send it to that address.  
**Michael Elliot:** s\*\*\*. I understand now.  
**Alvaro Rodriguez Villalba:** But if you are verifying a signature, then you need to pre-generate those signatures,  
**Michael Elliot:** Hang on. Why can't you just hang Why can't you just You can just sign it in advance,  
**Alvaro Rodriguez Villalba:** which is fine.  
**Michael Elliot:** right? You sign this like  
**Alvaro Rodriguez Villalba:** Exactly. Exactly. You need to send it in advance. But that means that you if you use somehow your spending key, you would need to whenever claiming a deposit, so whenever you see a new deposit, you need to sign with your spending account. So it will probably trigger Face ID or whatever protections you have on the spending on the spending  
   
 

### 00:19:00

   
**Michael Elliot:** Well, I was thinking that like surely there's a way to be aware of like an unclaimed note.  
**Alvaro Rodriguez Villalba:** key. Yeah. Yeah.  
**Michael Elliot:** Um,  
**Alvaro Rodriguez Villalba:** You will receive a notification that you have a new and clear  
**Michael Elliot:** yeah. So like, so then what I mean is like you can still like not do any signing yet and then when the user actually wants to do  
**Alvaro Rodriguez Villalba:** note.  
**Michael Elliot:** a like spend it like do a transaction, it'll it'll figure out that there's this unclaimed note and it it decides to use that instead. So then wouldn't the flow be that the user signs this one time via like pass keys  
**Alvaro Rodriguez Villalba:** No, but you have you have found way better some important details I think.  
**Michael Elliot:** and  
**Alvaro Rodriguez Villalba:** So whenever you are going to do an operation, you still don't know if you will use that unclaimed balance. The token will tell you during simulation because it depends on how many nodes you have limits and other steps. So before initiating the simulation, you still don't know and the simulation will fail if you have not resigned.  
   
 

### 00:20:02

   
**Alvaro Rodriguez Villalba:** So you need to sign basically between the time where you discover the new deposit and the time that you are trying to spend it somewhere in between you need to notify the the token and have it store a sigma for it.  
**Michael Elliot:** But is I thought the main variable here was the amount like the actual unclaimed note amount. That's what determines whether or not it's going to use it.  
**Alvaro Rodriguez Villalba:** Um, no, it depends. It depends on how many nodes you have. If if there is enough nodes to burn to be able to satisfy the the transfer, you could hardcode it, but it will be very brittle. You you know, you can make you can basically reimplement the token in the  
**Michael Elliot:** But but why would you need simulation for any of that?  
**Alvaro Rodriguez Villalba:** app.  
**Michael Elliot:** because you know the note values. So you can figure out which unclaimed notes to use for for  
**Alvaro Rodriguez Villalba:** Exactly. You can you can reimplement the token on the app, but then you will have an it will be basically the same as we thought,  
   
 

### 00:20:49

   
**Michael Elliot:** the  
**Alvaro Rodriguez Villalba:** right? Replacing the token with a fake one. Instead it just being TypeScript and and figuring out what the token is going to spend. But then it would be brittle if we add more logic to the token then it would break because maybe the token favors uh spending and claimed nodes rather than nodes or maybe there there is a limit like if you can only in a in a given in a given transaction you can only claim eight deposits. So maybe you think that you can claim all your deposits but really no. So, so you are re-implementing a lot of logic with  
**Michael Elliot:** What would be a scenario where what would be the scenario where like in the utility helper  
**Alvaro Rodriguez Villalba:** text.  
**Michael Elliot:** it um it can see an like pre-claimed notes of and it knows the value. Um what would be a situation where it um it won't actually be able to to claim it unless it's simulated? Like I'm not understanding that part.  
   
 

### 00:21:49

   
**Alvaro Rodriguez Villalba:** For example, if you have more than eight, you cannot claim more than eight in a in a transaction. Or maybe it wouldn't claim it if the balance is set up just with the first node and it will have you know and also you would need to be be sure that the token will the real token will choose the same and claim nodes as you are choosing ahead of time. So basically you're trying to predict the token is is what you're trying to to uh tell me here. It's like what if before simulating the token I predict what is going to do and sign ahead of time is what you are trying to to say  
**Michael Elliot:** Well, yeah.  
**Alvaro Rodriguez Villalba:** right?  
**Michael Elliot:** I just thought that we like you'd already be able to know all of the unclaimed notes and their  
**Alvaro Rodriguez Villalba:** Yeah. Yeah. Of course. Yeah. Yeah. Yeah.  
**Michael Elliot:** values.  
**Alvaro Rodriguez Villalba:** But then you you are effectively trying to predict what nodes the token what deposits the token is going to need a signature for.  
   
 

### 00:22:45

   
**Alvaro Rodriguez Villalba:** You're predicting the token execution and then generate the signature and then simulate.  
**Michael Elliot:** And and you're saying that like if you but by s so like by simulating it what do you actually gain out of it  
**Alvaro Rodriguez Villalba:** By simulating you are learning what the token is actually spending.  
**Michael Elliot:** because of the output like the nullifiers the side effects  
**Alvaro Rodriguez Villalba:** Yeah, you meet offchain effects and you can collect them. It's what we do for the T, right? We collect everything that the token is spending, pass it to the through some some logic and then send it to the T for signature. So basically what what I'm saying is that trying to predict what a contract will do is a little bit of an antiattern because now you  
**Michael Elliot:** Oh,  
**Alvaro Rodriguez Villalba:** have two implementations of the contract. one in typescript and one in mark.  
**Michael Elliot:** I think I understand.  
**Alvaro Rodriguez Villalba:** It is  
**Michael Elliot:** I didn't realize that. So you're saying that every single note or like unclaimed note the pixie that that it thinks is for is  
   
 

### 00:23:38

   
**Alvaro Rodriguez Villalba:** problematic.  
**Michael Elliot:** for it like for itself the pixie will just like preemptively simulate.  
**Alvaro Rodriguez Villalba:** Uh not exactly. Let's Okay. So my idea was imagine that we are still in a imagine that that the current  
**Michael Elliot:** Yeah.  
**Alvaro Rodriguez Villalba:** case we are still in a world where it's for a given L2 address right so you receive a notification from a separate contract that you have that the rel the resolver has published a contrafactor address for you and it has fed. So you get a notification you monitor it and see when when the the message is in the inbox ready to claim. What you would do there is to call the token contract and say, "Hey, token contract, there is an unclaimed deposit here that you can use. Save it for later." Um,  
**Michael Elliot:** Yes.  
**Alvaro Rodriguez Villalba:** and here is the data that you need. That is basically what what is the the SH secret.  
**Michael Elliot:** Mhm.  
**Alvaro Rodriguez Villalba:** So that way when you call transfer, it's transparent. The token will consume nodes and consume and claim deposits and it can consume and claim deposits because it already has all the information that it needs to consume that is the search the search secret.  
   
 

### 00:25:00

   
**Alvaro Rodriguez Villalba:** Okay. If you change that to um a stealth address instead of the L2 address now in order to consume you need a signature. So when you receive the notification and see the message in the inbox before calling transfer or interacting with the contract when you notify him hey here is all the details you need so later you can claim this deposit as needed you would need to generate the signature there or otherwise if if you don't do it when you learn about it you would need to basically figure out  
**Michael Elliot:** I get I get I get it interface of of Pixie.  
**Alvaro Rodriguez Villalba:** Yeah.  
**Michael Elliot:** It's expecting all the data up front.  
**Alvaro Rodriguez Villalba:** Yes.  
**Michael Elliot:** I get it. So,  
**Alvaro Rodriguez Villalba:** Yes.  
**Michael Elliot:** it's technically possible of the interface.  
**Alvaro Rodriguez Villalba:** There there is no just in time communication.  
**Michael Elliot:** So, it's like it's technically possible,  
**Alvaro Rodriguez Villalba:** Sorry for what?  
**Michael Elliot:** but it would be a redesign of the Pixie interface.  
**Alvaro Rodriguez Villalba:** Yes. Yes.  
   
 

### 00:25:54

   
**Alvaro Rodriguez Villalba:** Yes. Yes.  
**Michael Elliot:** Obviously  
**Alvaro Rodriguez Villalba:** Stopping mid simulation and calling uh your caller the app it is something that is not not doesn't exist anymore.  
**Michael Elliot:** I I don't want to add like any complexity uh if possible but what about a pattern where you can have like a general purpose callback as part as part of the data like an almost like a like an oracle I  
**Alvaro Rodriguez Villalba:** Yeah,  
**Michael Elliot:** guess  
**Alvaro Rodriguez Villalba:** but that doesn't exist. That that is possible, but that doesn't exist currently. And I'm sure Grego will  
**Michael Elliot:** essentially it's like Oh man.  
**Alvaro Rodriguez Villalba:** cry.  
**Michael Elliot:** Push the push it back, boys. Push it  
**Alvaro Rodriguez Villalba:** And and also we we have way the another problem that is do you have actually the  
**Michael Elliot:** back.  
**Alvaro Rodriguez Villalba:** R1 private key because to derive a ST address you need the private key exposed you need access to the private key because you need private key time plus share secret time G to derive the new address and probably for the R1  
   
 

### 00:26:48

   
**Michael Elliot:** Oh, yeah. Oh, yeah. That's what you're saying. I see what you're saying. Um yeah,  
**Alvaro Rodriguez Villalba:** you don't have the private key you can only sign with it right because it's in an enclave or whatever  
**Michael Elliot:** I mean it could be decoupled. I think it's actually the idea was that it's like you're not you're not baking in a recipient. You just But um I've got another idea. Um and also probably worth backing up just a quick moment. So I we'll try to I'll try not to spend I know we've got the call happening in like 36 minutes.  
**Alvaro Rodriguez Villalba:** Mhm.  
**Michael Elliot:** So um I was writing a reply but I that's why I wanted to jump on the call. It would kind of be easier. So uh there's one thing I think that actually uh we need we need as a requirement. Um I should have mentioned it earlier so that's my bad. Um but basically like uh I think so there's the concept of like an account registry.  
   
 

### 00:27:33

   
**Michael Elliot:** Um is this big enough text on my screen?  
**Alvaro Rodriguez Villalba:** Uh, a little bit bigger, please. Yeah, I can see it better  
**Michael Elliot:** Yeah. So I was just what I was asking here about was like uh so that here I'm linking to  
**Alvaro Rodriguez Villalba:** now.  
**Michael Elliot:** um linking to Yeah.  
**Alvaro Rodriguez Villalba:** Yeah. To the regry.  
**Michael Elliot:** Yeah. Exactly. Yeah. So like what I'm getting at is if we have a more general purpose like account registry and then we on L1 then we use this stable identifier as the actual primary key um and then and that that maps to um the actual user entry and then we have the tags they point towards the stable identifier. And so the idea here is that you can rename tags in the future. So that's that's the key requirement I was referring to.  
**Alvaro Rodriguez Villalba:** Ah, okay.  
**Michael Elliot:** Yeah,  
**Alvaro Rodriguez Villalba:** That's fine. Yeah, that's a layer of indirection that is not a problem at all.  
**Michael Elliot:** should mention this  
   
 

### 00:28:17

   
**Alvaro Rodriguez Villalba:** No. Yeah. And and that stable identifier would be fantastic because if it's a public key or a hash of a  
**Michael Elliot:** one.  
**Alvaro Rodriguez Villalba:** public key like an address or whatever, you could use it to update your entry because that's one question that I had like how do you update your own entry?  
**Michael Elliot:** Exactly. It could either be that or like the ownership key could be one of the entries, you know, in the actual value.  
**Alvaro Rodriguez Villalba:** Yeah, I  
**Michael Elliot:** Uh and then so then that would be the main and so yeah so then obviously like in the context of the  
**Alvaro Rodriguez Villalba:** assume  
**Michael Elliot:** um in the wallet in money you'd be storing this and then that could also um allow that to to figure out that like the tags changed. Um and then also this is the relating to like the rollup version. So I didn't think this to why I didn't send it yet, but there's some edge cases here. But in summary, we could use the um the Aztec rollout registry as the canonical source and then that can basically well I mean so you've got the CCIP resolver that can obviously stop resolving once  
   
 

### 00:29:12

   
**Alvaro Rodriguez Villalba:** Yes.  
**Michael Elliot:** once the roll  
**Alvaro Rodriguez Villalba:** Yes. Yes. Yes. in in my design, I think that the CCIP registry fails,  
**Michael Elliot:** however  
**Alvaro Rodriguez Villalba:** but then maybe because I updated this late yesterday, so maybe you have another version or something,  
**Michael Elliot:** I haven't yet.  
**Alvaro Rodriguez Villalba:** but I think I have a I I think I added in the create to the version that the user wants  
**Michael Elliot:** Yeah.  
**Alvaro Rodriguez Villalba:** and then uh it checks so it can fail there.  
**Michael Elliot:** Oh, sorry. Oh,  
**Alvaro Rodriguez Villalba:** Yeah.  
**Michael Elliot:** perfect. Cool.  
**Alvaro Rodriguez Villalba:** And exactly.  
**Michael Elliot:** That's what I was trying to I should Yeah,  
**Alvaro Rodriguez Villalba:** And that that way you need to go to your with your recovery key and recover if it's stuck there.  
**Michael Elliot:** but that's good. You know, that's that's better.  
**Alvaro Rodriguez Villalba:** the the resolver should have a stop.  
**Michael Elliot:** That's better than having it go to the old roll up.  
**Alvaro Rodriguez Villalba:** Oh yeah, absolutely.  
   
 

### 00:29:48

   
**Alvaro Rodriguez Villalba:** Yeah. Yeah. Yeah. Yeah.  
**Michael Elliot:** So,  
**Alvaro Rodriguez Villalba:** So it was the two options, right?  
**Michael Elliot:** yeah.  
**Alvaro Rodriguez Villalba:** Like for uh currently since there is neither version and we still use recipient hash uh then you have a problem because it could end up in the in the new roll app with the old address. So funds lost very problematic. But there were two options. One was use a stealth address as recipient and it has the problems that your stealth key which is an Ethereum key derived from the master one becomes a spending key might be fine but seems dirty uh in in the sense of security and  
**Michael Elliot:** Yeah.  
**Alvaro Rodriguez Villalba:** the other option was okay so when you update your L2 address you also update your version and keep them in sync that way so that the version can be embedded in the stealth uh deposit contract and the stealth deposit contract can reject depositing to a portal that is associated with  
**Michael Elliot:** Let me was the other option to have the rollup version in the constructor of the delta  
   
 

### 00:30:41

   
**Alvaro Rodriguez Villalba:** mismatching.  
**Michael Elliot:** pod?  
**Alvaro Rodriguez Villalba:** Yeah. Yeah.  
**Michael Elliot:** Yeah. Okay,  
**Alvaro Rodriguez Villalba:** Yeah.  
**Michael Elliot:** makes sense.  
**Alvaro Rodriguez Villalba:** That's that's the the second one.  
**Michael Elliot:** Okay, cool. Um, yeah, that's that's that's awesome.  
**Alvaro Rodriguez Villalba:** Yeah.  
**Michael Elliot:** And yeah, I think this account registry can be also helpful for other entries too um as a general purpose. And by the way, the stable identifier and I haven't I don't know what this can be yet. Ideally, it's derived from the Aztec address. It can authenticate, but it can also um be provable perhaps that it's it's owned by the AIC address. So derive, for example, from the tagging public key like that, you know what I mean?  
**Alvaro Rodriguez Villalba:** Mhm.  
**Michael Elliot:** rather than having to publish tagging public key directly,  
**Alvaro Rodriguez Villalba:** Yeah.  
**Michael Elliot:** some kind of like stealth address from the tag and public key or I think like my was saying about like yeah I appreciate what you in that meeting when we talked about it having like a different I guess a second slot to use.  
   
 

### 00:31:34

   
**Michael Elliot:** So maybe that could be the second slot or just yeah something that allows  
**Alvaro Rodriguez Villalba:** It doesn't matter much. The only thing is that if it's if it's one of the  
**Michael Elliot:** that  
**Alvaro Rodriguez Villalba:** address per image keys then the derivation to an address cannot be proved on an L1 which is a limitation because it's posidon and uh that sum of those keys need to be drum kingkin cannot be k1  
**Michael Elliot:** But you could you could probably do it on like um the new roll up proving system, right? If you wanted to ever do it on  
**Alvaro Rodriguez Villalba:** Yeah, or in one circuit, but that's expensive.  
**Michael Elliot:** 01\.  
**Alvaro Rodriguez Villalba:** So maybe or for updating your details, it would not be ideal. It would be better to have a public key there. But I have not thought much about it.  
**Michael Elliot:** Yeah.  
**Alvaro Rodriguez Villalba:** It depends on what what we plan to use it for, basically.  
**Michael Elliot:** Yeah. Yeah. So, the thinking here would be like uh if we ever wanted to maybe allow like non-interactive auto migrations and the thinking here would be that maybe we can get a copy of um the key sash um and like other other parts of this tree so that so that once we know what the new account we obviously we're going to know in advance of the rollup what the the new V keys will be we could actually like deterministically reconstruct and pro  
   
 

### 00:32:59

   
**Michael Elliot:** provably reconstruct um the users's new L2 address ourselves. And  
**Alvaro Rodriguez Villalba:** This won't work always. This will work only for very very specific changes to other spray image format because imagine  
**Michael Elliot:** so  
**Alvaro Rodriguez Villalba:** that you now have one new key under key hash and you need to regenerate it. You would need the master secret key.  
**Michael Elliot:** if you have one,  
**Alvaro Rodriguez Villalba:** Oh, a a new key.  
**Michael Elliot:** sorry.  
**Alvaro Rodriguez Villalba:** Imagine that the other spray image now has four instead of three. You actually need the secret.  
**Michael Elliot:** Oh, and the structure itself  
**Alvaro Rodriguez Villalba:** Yeah. Yeah. And that's going to happen for B5,  
**Michael Elliot:** changes.  
**Alvaro Rodriguez Villalba:** for example. So, you can't already use that that system in  
**Michael Elliot:** Uh, yeah, I think you're right.  
**Alvaro Rodriguez Villalba:** B5.  
**Michael Elliot:** Okay. So, we we'll keep that, I guess, always interactive. It shouldn't be an  
**Alvaro Rodriguez Villalba:** Yeah, there might be some migrations. For example,  
   
 

### 00:33:43

   
**Michael Elliot:** issue.  
**Alvaro Rodriguez Villalba:** if the address schema doesn't change, then probably you can do the non-interactive version, the non-interactive upgrade. But it it is a little bit dangerous um because how do I prove that it is the same proving system as the new rollup?  
**Michael Elliot:** Yeah, I see what you're saying.  
**Alvaro Rodriguez Villalba:** So I I yeah it it is a verification key.  
**Michael Elliot:** Okay. Well, how about this?  
**Alvaro Rodriguez Villalba:** It's opaque, you know.  
**Michael Elliot:** Yeah,  
**Alvaro Rodriguez Villalba:** So you don't know what's  
**Michael Elliot:** fair enough. Um, okay. And there's one last thing before because I think yeah, good to have some time free before the next call to get some fresh air.  
**Alvaro Rodriguez Villalba:** inside.  
**Michael Elliot:** Um, just one last thing then with this stable identifier, right? What if um what if a damn it what was my thought? Come on. What if in Okay, what if we had a way to redirect rather than rejecting the old addresses, what if we had a way to um because obviously we'll know the new portal contract for the new rollup.  
   
 

### 00:34:42

   
**Michael Elliot:** What if we could redirect the funds that way?  
**Alvaro Rodriguez Villalba:** But you don't know the new address, the new recipient address.  
**Michael Elliot:** But what if instead you provided this you committed over the stable identifier and then and then this could  
**Alvaro Rodriguez Villalba:** Oh, yeah. Yeah, yeah,  
**Michael Elliot:** be Okay,  
**Alvaro Rodriguez Villalba:** yeah, yeah. Absolutely. Yeah, yeah. That that was why I wanted to to use stealth addresses for for deposits because that  
**Michael Elliot:** cool.  
**Alvaro Rodriguez Villalba:** way you are no longer tied to a version for your  
**Michael Elliot:** Right. It's not authentication anymore. So, this wouldn't be an this wouldn't be for authentication. It would like you'd still use your account contract,  
**Alvaro Rodriguez Villalba:** deposits.  
**Michael Elliot:** but this would be provably the same the same account contract. Does that make sense?  
**Alvaro Rodriguez Villalba:** Um no that you you cannot prove that it is the same contract I think.  
**Michael Elliot:** Well, like say say the current roll up um and you can have this  
**Alvaro Rodriguez Villalba:** Uh  
   
 

### 00:35:35

   
**Michael Elliot:** derable like for example let's say that this was actually the tagging public key on the V4 rollup like on the V4 like VM you could you could actually prove that this is the stable identifier or the tag and public key um And then as you can you can reconstruct the L2 address. What I'm getting at you can provide the pre-image to reconstruct the L2 address with this in the right location the tag and public key. So now you can prove um that it is it is actually the same. It it  
**Alvaro Rodriguez Villalba:** So on the token contract you would affect claiming for every address that  
**Michael Elliot:** is  
**Alvaro Rodriguez Villalba:** shares the same target public key. Then I I can just create a new address that has the same target public  
**Michael Elliot:** exactly exactly yeah I think is there any way to  
**Alvaro Rodriguez Villalba:** keys.  
**Michael Elliot:** um  
**Alvaro Rodriguez Villalba:** then then you are reinventing stealth addresses because then you're saying okay exactly I require  
**Michael Elliot:** and then it's back to the original and  
**Alvaro Rodriguez Villalba:** a signal to by the private key of this and then this  
   
 

### 00:36:34

   
**Michael Elliot:** Wait, wait. I've got it. We do the private tag.  
**Alvaro Rodriguez Villalba:** yeah  
**Michael Elliot:** The tag with private key.  
**Alvaro Rodriguez Villalba:** so so yeah it is basically stealth addresses so we have two ways right like  
**Michael Elliot:** You authenticate. As long as if you authenticate,  
**Alvaro Rodriguez Villalba:** if exact exactly  
**Michael Elliot:** then you break the um you break the lazy.  
**Alvaro Rodriguez Villalba:** exactly or you don't break it but then you need to ask user for signatures whenever you discover a new deposit which is not ideal UX wise or the other option that is you use an safer key for deposits that you can keep in memory but then it's more  
**Michael Elliot:** Wait, I've I've got an idea. Might not You might not love it, but maybe I'll just say it quickly. Um anyway,  
**Alvaro Rodriguez Villalba:** dangerous.  
**Michael Elliot:** uh what about if you discover the unclaimed notes and you're saying currently you pass that into the pixie with all of the pre-im images that it needs and then the pixie takes care of it going forward, right?  
   
 

### 00:37:24

   
**Michael Elliot:** So what happens if that was application instead?  
**Alvaro Rodriguez Villalba:** Mhm.  
**Michael Elliot:** If so, the application didn't let the pixie know yet. Uh, yeah. Okay. I see. The whole thing's f\*\*\*\*\*.  
**Alvaro Rodriguez Villalba:** Yeah. Yeah. Exactly.  
**Michael Elliot:** You're not that it needs to be the same logic that figures out which notes to use.  
**Alvaro Rodriguez Villalba:** So  
**Michael Elliot:** Um, which would be in this case. And so it needs so the only solution I think is some kind of oracle call back like some kind of call back to accept something at the time uh like on on the fly as it's doing it once the pixie figured out which  
**Alvaro Rodriguez Villalba:** Yeah,  
**Michael Elliot:** notes.  
**Alvaro Rodriguez Villalba:** but I I I don't think that will fly with the fairies. You can try. I I don't mind at all.  
**Michael Elliot:** That's all right.  
**Alvaro Rodriguez Villalba:** For for me,  
**Michael Elliot:** We can work around it.  
**Alvaro Rodriguez Villalba:** it's makes many things even simpler,  
**Michael Elliot:** That's all right.  
   
 

### 00:38:08

   
**Alvaro Rodriguez Villalba:** but I don't think that will fly.  
**Michael Elliot:** We can figure out all Yeah. Thanks for your time on on the call. I appreciate it. That was  
**Alvaro Rodriguez Villalba:** But yeah, the basically the decision tree. So, so it's um so it's a we get like a clear mind like  
**Michael Elliot:** helpful.  
**Alvaro Rodriguez Villalba:** a clear idea in our mind. is okay in migrations currently the system is is fact okay because well no not currently because I chose one of these parts but yesterday the system was fact uh  
**Michael Elliot:** Yeah. Yeah.  
**Alvaro Rodriguez Villalba:** so basically in migrations we had two parts of fixing one was uh user entry has roll up a version or it doesn't okay if it does have roll up version then you have some downtime in deposits that means that until you have migrated  
**Michael Elliot:** Yeah, that's and that's fine.  
**Alvaro Rodriguez Villalba:** people cannot deposit to you. I I think it's fine.  
**Michael Elliot:** That's fine.  
**Alvaro Rodriguez Villalba:** That's why I chose that after talking with NA.  
   
 

### 00:38:57

   
**Michael Elliot:** I think it's the best outcome, best option given that the alternatives  
**Alvaro Rodriguez Villalba:** And the other option is to use a K1 key as the deposit. So a stealth address for deposits instead of receipt hash. that one that the second leg h has to uh well one possibility is either you sign everything well implies that you have to sign everything whenever you discover it and that means that you have two options either to use a safe key that requires the user to authenticate every time then it's bad UX or you use an unsafer key that you keep in memory and that way you can sign without us requesting thing for the user authentication but then it's unsafe. It is it is not unsafe but it is worse. So that that's basically the decision tree, right? like you you have these two options  
**Michael Elliot:** Yeah. Wait, you missed the other you missed the fourth one is ask to implement the call back  
**Alvaro Rodriguez Villalba:** then or or the third  
**Michael Elliot:** or  
   
 

### 00:39:57

   
**Alvaro Rodriguez Villalba:** one that is ask to implement like an arbitrary call back during execution which I don't think will happen but but if you manage to convince him I will invite you to a beer in the next set  
**Michael Elliot:** Please, Gregory. It It fixes the UX. It makes the UX so much nicer. We need this. All  
**Alvaro Rodriguez Villalba:** but yeah that's that's basically idea because it would also make things easier for oxide because currently we are simulating  
**Michael Elliot:** right.  
**Alvaro Rodriguez Villalba:** once and then collecting all the effects and then we simulate another time just because of  
**Michael Elliot:** That's the That's two reasons we need it now,  
**Alvaro Rodriguez Villalba:** that.  
**Michael Elliot:** right? There's two compelling reasons here.  
**Alvaro Rodriguez Villalba:** Well actually maybe the callback wouldn't solve it in our case in the because we we do need the consolidated view  
**Michael Elliot:** That's  
**Alvaro Rodriguez Villalba:** of everything. So yeah. Yeah, maybe not. But but in the in the stealth deposit one it is it is it will be good because it will basically allow just in time offs but he went great great lengths to avoid that call back for for outwits because if you remember it's basically the same problem.  
   
 

### 00:41:01

   
**Alvaro Rodriguez Villalba:** So the way they got around with it was swapping the account contract and they decided that that was easier than having arbitrary call backs to the user.  
**Michael Elliot:** Yeah. Or may maybe like uh for the next version, the next roll up and the next, you know, the next uh stealth addresses, this can be Yeah. We could use that approach instead. And then that's fine because then it gets rid of the old ones. They just cease to function. Um and then then there's more time for us to like think this other pattern that might be more  
**Alvaro Rodriguez Villalba:** Yeah,  
**Michael Elliot:** general.  
**Alvaro Rodriguez Villalba:** but for for now I think that the downtime during the time that the user has not migrated is a good enough compromise solution. It's like, okay, if you have, it's not like unreasonable, right? If you're trying to send funds to a user that hasn't migrated yet, you see an error and somebody sends a message to you, hey man, go to the n upgrade your open your app because I want to send you money  
**Michael Elliot:** Yeah. Yeah.  
**Alvaro Rodriguez Villalba:** basically and it's only a migration.  
**Michael Elliot:** Yeah. Exactly. I think that's fine.  
**Alvaro Rodriguez Villalba:** I I think it's a compromised  
**Michael Elliot:** Yeah.  
**Alvaro Rodriguez Villalba:** solution because whenever you open  
**Michael Elliot:** No, I think that works pretty well. Cool. Yeah.  
**Alvaro Rodriguez Villalba:** your app, I guess that you would automate so or be requested  
**Michael Elliot:** Yeah. Yeah. Exactly. Yeah. Or maybe modal,  
**Alvaro Rodriguez Villalba:** to Yeah.  
**Michael Elliot:** but like pretty much like automatic.  
**Alvaro Rodriguez Villalba:** But in your face, it would be in your face. Yeah.  
**Michael Elliot:** Yeah,  
**Alvaro Rodriguez Villalba:** Yeah. Okay. All righty.  
**Michael Elliot:** cool. Thanks. I very appreciate that, mate. We'll chat soon on the next call.  
**Alvaro Rodriguez Villalba:** Thank See you. Bye. Bye.  
   
 

### Transcription ended after 00:42:28

*This editable transcript was computer generated and might contain errors. People can also change the text after it was created.*
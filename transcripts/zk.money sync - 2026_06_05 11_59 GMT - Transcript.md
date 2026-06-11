## **zk.money sync \- 2026/06/05 11:59 GMT \- Transcript**

# **Attendees**

Alvaro Rodriguez Villalba, Bruno Lulinski, Charlie Lye, Joe Andrews, Leila Wang, Michael Elliot, Mitchell Tracy, Niall Cheetham, Porco R, Randy Quaye, Theo Madzou

# **Transcript**

Mitchell Tracy: Yeah, for Okay, so yeah, as I was saying, I wanted to call this meeting to see how we did against our goals from last week and then see how many distinct and discreet pieces of work we can be running. why is that?

Michael Elliot: Sorry, I stopped the video recording. We just need the transcript.

Mitchell Tracy: Did you fix it?

Michael Elliot: So, I think be okay.

Michael Elliot: I admit because rather than having to do we only need the transcript there, I don't think we need the video recording. Yeah, we get something. Yeah.

Mitchell Tracy: Perfect. Okay.

Mitchell Tracy: See how many things we can have going at once and how many people we need to do it. So, as we discussed, this is what we had laid out as far as goals for last week.

Mitchell Tracy: So I think we should just run from the top down unless somebody else has a better idea just and again my goal here is just to get a grasp of do we understand these pieces that we set out to understand and then do we have a clear idea of are and then once we have all of those units of work we can lay them out and then assign owners for deliverables for next Friday. Does that sound like a plan? Wait. Okay.

Michael Elliot: Sounds good.

Mitchell Tracy: So, yeah. Yeah. Yeah.

Michael Elliot: Sorry, I was sorry for the thumbs up. I hit the wrong one.

Mitchell Tracy: All good. I'll start at the top. I post it over here. I saw these docs.

Mitchell Tracy: And so then that's maybe the first question is do these docs cover I didn't have a chance obviously to review all of them. and I did have some questions on parts that I probed into, but are we satisfied that we have a written understanding of how these pieces work?

Michael Elliot: So this is very much sort of work in progress.

Michael Elliot: The contact discovery especially

Theo Madzou: Yeah. yeah,…

Theo Madzou: contact discovery. There's some stuff still written up on your Notion I've just shared it. cuz there's some things to consider regarding someone's discoverability. Someone may want to not be discoverable and we need to consider those cases which has not been For now it's like everyone is discoverable account creation. I think Porco has cover everything on this key derivation. there's still some research on the PRF support and migration. I don't think that's covered in this talks.

Joe Andrews: Can I make a suggestion for contact discovery that we just forget make everyone discoverable for V1? The old zk.money was everyone was discoverable.

Joe Andrews: I know it's a useful feature, but it feels like we can add that when we migrate to V5 potentially. correct.

Theo Madzou: On migration to V5,…

Theo Madzou: V5 is supposed to be out mid July,

Joe Andrews: We don't know yet though when it will actually be. So we still plan to deploy this on V4 even if we just use it so we can do the migration.

Michael Elliot: Yeah, the initial thinking was that once you've let everybody know, your L2 address, you can't take that back. But given that it's going to change anyway on V5, it's a midpoint. So that should be fine to just Yeah.

Michael Elliot: But the default flow is like the mapping

Mitchell Tracy: Though I will point out that that still doesn't give us a lot of time to figure out…

Mitchell Tracy: if we're going to make them not discoverable for Unless you're going to accept downtime at the outset of the V5 roll up…

Mitchell Tracy: because as soon as V5 upgrade goes through, then the V4 app is pretty much bricked.

Joe Andrews: We can always do a second migration…

Joe Andrews: if needed right on V5. So yeah, I think it's Yeah. Yeah.

Mitchell Tracy: Very true. Yep. key derivation. Sorry, what did you say was outstanding here?

Theo Madzou: So on the key derivation Porco can attest to that,…

Theo Madzou: but we're still researching the PRF support And it's a mistake of it. you want to go ahead

### 00:05:00

Porco R: So PRF has this divergence issues across devices which is kind of well known in the Apple community. so sometimes you get different PRF values among based on the same input across different devices but there's a workaround if you always go through two code path so suppose you create a pass key on your iOS device and then you try to extract the same pass key with the same PRF on your laptop on browser if divergence happens

Porco R: you get different PRF. But if you go through this QR code path which shows QR code on your laptop and you scan it in that way you can always get the same PRF to your laptop because PRF comes from your iOS device which you created it. So I think this is solid workaround in recovery path.

Theo Madzou: That circle up.

Porco R: Yep.

Joe Andrews: Have we tested that? If you lose your phone,…

Porco R: So, this is what I was going to mention. If you lose your phone and a divergence also happens, there's no way to Recover your secret key.

Joe Andrews: if you get a new phone and you go through QR code, Is it deterministic when that happens?

Porco R: If divergence happens between your old phone and new phone, no. And I haven't tested it before yet.

Joe Andrews: Cuz it feels like we maybe just need to do some more testing here and try and simplify down to what is supported and then just work around this, I guess. But yeah, do you need people to install the testing app

Porco R: But I feel like even if we've done testing asking 30 people at labs to do all the test but there's going to be new edge cases. So it's not something like we can cover older edge cases which I'm a little bit concerned. so yeah the question is if we are fine if this divergence happens and then somebody lose phone and then is it still user's fault or it's our fault

Joe Andrews: If we warn them it's the user's fault, but ideally is it random or is it a certain device and iOS version secret key from the pass key.

Porco R: It's …

Theo Madzou: Yeah, it's an extension of WebAuthn.

Joe Andrews: Is it deterministic that…

Joe Andrews: where we could detect it porco or is it just random…

Porco R: what I mean by I'm not sure…

Joe Andrews: then if you…

Porco R: if I've Yeah.

Joe Andrews: if you use it on iOS 20.1 there's always divergence and…

Joe Andrews: Mac is it a software issue or is it randomly sometimes divergence will occur?

Michael Elliot: Is it consistently on a different device?

Theo Madzou: I don't think it's hardware…

Theo Madzou: because I think Porco you mentioned that when you updated macOS from one version to another the output changed.

Porco R: And And divergence go fixed after I bumped

Theo Madzou: So it's saying must be a software implementation issue. Also one thing to bear in mind is that for now we're talking within the context of iOS only.

Joe Andrews: Okay. Then…

Joe Andrews: then I think we just need to do more testing and be very strict. even if s we say it only works on iOS whatever we are 23 plus plus We just need to clearly detect that and make sure that we're Yeah.

Theo Madzou: So when we expand support to Android this is going to become even messier.

Joe Andrews: I would bet that Android is done a better implementation just because they usually have historically. yeah. But yeah, we need to test all this for and can we offer a couple of solutions that work 1Password seemed to work in most cases and YubiKeys. So if we can offer a couple of solutions, then I think it's fine.

Joe Andrews: I think we need to just have someone own this and write down a very scoped list of the devices and…

Joe Andrews: and software and password managers this works on and…

### 00:10:00

Mitchell Tracy: And then it sounds like we also want to do some internal trial testing.

Joe Andrews: then go from there.

Porco R: Yep. Good.

Joe Andrews: or built an app.

Theo Madzou: Yep. Wait,…

Joe Andrews: You're on TestFlight. You should have access to the second app which lets you do this and test the recoverability between Mac and…

Joe Andrews: yeah between devices basically. So

Theo Madzou: did you extend this to everyone Porco the PRF app?

Porco R: Not yet.

Porco R: Not yet. I don't think. Yeah, I've just invited a couple people that I asked to test it. I should just publish it to all the people at labs and announce it somewhere in How we do that? Okay.

Mitchell Tracy: Yeah, please do.

Theo Madzou: Wait. So the summary on the contact discovery was that the discoverability should not be customizable for V4.

Mitchell Tracy: So, back up on contact discovery. I'll lay this out like this is analyze resign. So, these will all be for next week, the 12th

Michael Elliot: I think as long as there's no details that are published that the person wouldn't want published it should be okay because obviously you can't take it back at that point. So in other words…

Mitchell Tracy: Is this something that we

Michael Elliot: if it's going to change on V5 then it doesn't really matter…

Theo Madzou: Yep.

Michael Elliot: if it was revealed is my thinking as long as that's the case and even then it's going to be a smaller number of users V4. So I think if we just get it working, we can add that feature for V.

Mitchell Tracy: and finalize the design and demonstrate it working next week. I don't have a sense of how much still remains to be nailed down.

Michael Elliot: So the design is pretty much just a matter of not publishing discoverability.

Mitchell Tracy: Yeah. Mhm.

Michael Elliot: So the mapping between the tag or the name hash and the L2 address on L1 so that people can't automatically so stealth deposits won't work and there's also the consideration of maybe they want to share it with just the resolver but not publish on chain so there's a few different gradient options here and…

Mitchell Tracy: Okay. Listen.

Michael Elliot: it means that you won't be resolvable via the app even L2 to L2 so you'd have to do an out of band way to add that contact or share it with them which could be whatever. So for example, maybe you want to you share your contact by the share sheet or they scan your QR code in person like a signal does it. but yeah, essentially if there's not the idea would be it's not publishing it and…

Mitchell Tracy: They're not

Michael Elliot: the user has that choice if they wanted to.

Joe Andrews: It sounds like then the design is simpler you're either in the registry you're not right and the registry is discoverable so then it's just a case of do you send the transaction that is

Niall Cheetham: So the essence of the problem is as soon as you become discoverable,…

Michael Elliot: Yeah, first

Niall Cheetham: you can't become undiscoverable. But because your L2 information and…

Mitchell Tracy: There you go.

Niall Cheetham: stuff is published doesn't matter if you remove yourself from the registry. It's like that historic state is still there for that account. But if you had a different identifier for self addresses because technically the L2 address if we go with the design that Alvaro and Jan did where you like lazily claim technically the L2 address is not actually needed. It's just some kind of stable identifier that is needed in that mapping. And if you can derive that in the smart contract then in the bridge thing then it doesn't actually leak your L2 address which is fine. That's the open question. Everything else it is

Alvaro Rodriguez Villalba: Yeah. Yeah.

Michael Elliot: And so just to clarify that that's just to for stealth deposits or…

Michael Elliot: if you want to deposit yourself but for L2 to L2 that's another question of being able to resolve by attack whether that's on chain or we provide that through a resolver.

### 00:15:00

Alvaro Rodriguez Villalba: Yeah. Currently the schema assumes that deposits are associated with an L2 address. So there are other ways like not storing the L2 address in the registry and sharing it with the resolver or just using a stealth addresses instead of the recipient being a L2 address. There are some solutions for that but there they have trade-offs. Currently the simplest one is to keep the L2 address in the registry…

Alvaro Rodriguez Villalba: but it will change when an upgrade happens.

Alvaro Rodriguez Villalba: So you really become undiscoverable again whenever a roll upgrades I don't think we have a choice right now because the other options have bigger issues for example going stealth addresses instead of recipient requires you to…

Mitchell Tracy: Is this something that we can decide just today?

Mitchell Tracy: Right. Perfect.

Alvaro Rodriguez Villalba: then claim deposits with an unsafe key and things like that that are currently we don't know how to resolve properly.

Mitchell Tracy: So then it just sounds like this needs to be written up. That's all. Okay. Is that I Sure.

Michael Elliot: So there are kind of two concepts here I think Mitch to couple it the one that you just kind of were alluding to I'm pretty sure that's pretty much written up already that's the latest update from Alvaro on the doc on the deposit spec…

Mitchell Tracy: Yeah. Right.

Michael Elliot: but the contact discovery is an actual feature in the app or when you on board you want to have the ability to toggle that off. So it's never published. you can go into the settings and do it later on. so maybe during the migration flow then at that point for V5 you could choose to become fully full private mode and…

Mitchell Tracy: All right.

Michael Elliot: then we wouldn't publish the new L2 address. it would break CCIP resolving and self deposits through that flow. But that's fine. the user can always generate their own a selfgenerated stealth deposit address as another way to do it without revealing their L2 address. So that's fine as a separate flow.

Mitchell Tracy: So is that the app flow then written up like that we expect to support in V4.

Niall Cheetham: The one that's needed in V4 is just the one that current we're always discoverable.

Niall Cheetham: The one that's in that document is like the V5. And I think we've answered questions here. So, it should be final.

Mitchell Tracy: All right.

Michael Elliot: I guess.

Michael Elliot: Yeah, the current implementation is what we can go with, which is great. I think it's a matter of adding a toggle to remove a feature is the perfect five.

Mitchell Tracy: All Perfect. Love to hear it. So here we have to coordinate User testing of key, right? Awesome.

Mitchell Tracy: Migration this is again another app flow specifically but just what is that UX I thought needed we needed to nail down from when we have V4 and then V5 and then V4 is no longer canonical. Yeah. Exactly.

Joe Andrews: Yeah, this is just what happens in the app of a queue of transactions. I think we weren't probably going to get to this this week. It was like a stretch goal, but I do think we need a write up of we should have tried this on test net we deploy another enclave system in there. We do an app update. What happens? does the app automatically create exit door proofs? Does it cue things up? and what is the intended UX does the app block for 30 minutes or can we queue things up and actually do things and what actually happens for CCIP resolver migrations what happens for …

Joe Andrews: what happens for kind of the registry all of these things we can likely change we can fake a V4 to V5 migration by just changing one line in the account contract and…

Mitchell Tracy: Yeah,…

Mitchell Tracy: So that's what I had meant by designing that UX flow, not implementation, but just having an understanding of what is the order of operations that the app needs to

### 00:20:00

Joe Andrews: everyone will get a new address. so we can do some things there that make it a pretty realistic test. So it feels like we need to just sit down next week and coordinate across the board on that. it's going to be yeah and just have a time like a Gantt chart almost of what happens when and then we can then do it again on mainnet. I think the current thinking from Mike jump in if I'm misspeaking here but is just to show a screen that says you have to migrate and kind of Yeah.

Michael Elliot: Yeah, exactly. It'll be pretty much a oneclick thing. we may need to get signatures at that point to update the mapping on L1. and then there'll be a rollup version scoped mapping as well in the L1 account register contract or the one that is in spec and then at that point also so the stealth deposit contract can also check the canonical rollup version and it'll basically reject actually going all the way through and the CCIP resolver will also fail at that point as well.

Michael Elliot: So even if the resolver still does provide an address it wouldn't work. So then because it wouldn't actually port through effectively the ENS CCIP functionality just ceases to work because of the code canonical rollup version the changes and then it's a matter of the user having to update the mapping with the new L2 address when they're ready. and this will all be exposed to user as a simple modal that a prompt when they open the app the next time to accept and also it should support ideally or V4 to V6 which I think you should also be okay as long as that process works so that you don't miss out…

Michael Elliot: if you miss the roll up for example obviously that's not going to happen to V5 but it's worth considering if you can just jump to rollups

Joe Andrews: It may do…

Joe Andrews: because we may deploy a new portal on V5. So the portal instances are not bound to just being updated at Yeah.

Michael Elliot: modular, right? you actually fully exit and then you come all the way back in just appears to the user like it's going across and…

Joe Andrews: Yeah. Yeah. Yeah. Yeah. Yeah. It'll be more like oxide one to three sort of thing. Yeah.

Michael Elliot: ideally I think it should be technically okay. Ideally we get one or two or whatever how many ciches we need at that point and that covers the full flow across the portals on L1.

Joe Andrews: Yeah, you don't have to go four to five to six. You can skip it.

Joe Andrews: So, it should be fine. the app is the source of truth, It's basically saying this is what's going to happen.

Michael Elliot: Wait.

Michael Elliot: Does that mean it will have to just forever run? That's fine. forever on oxide v4 to the original zk.money in a way you get the froside that makes sense.

Mitchell Tracy: No, like I think and…

Mitchell Tracy: I briefly talked about this at the onsite. I think you would just have a finite support window after which you would drop it and they would need to manually recover.

Michael Elliot: Sure, that makes sense.

Joe Andrews: Talking about that,…

Joe Andrews: we do need to clearly make sure that the recovery kit and other things don't convince people who've got balances in old zk.money that they can somehow recover.

Joe Andrews: So, we need Charlie flagged us in a day, but we need to point them to the old recovery kits.

Mitchell Tracy: Who's owning just the design work here?

Mitchell Tracy: I said, what are the screens and order of backing operations? Sure. Yeah. Yeah.

Joe Andrews: I think where I got to last week was that we didn't have an end to end test in oxide that has done this so I think that that seems like one chunk of work like we need to have an end to end test that shows this works and then in the background we could probably paralyze the UX design but I think there's probably do two distinct chunks of work here. Okay.

Mitchell Tracy: So I have this and my update here is sorry I I should have this today where it's exactly that you have one it's running on anvil but it should work. But you have Anvil running. You deploy a V4 roll up to it. You deploy V4 oxide to it. you do your stuff on oxide. Then you can deploy a V5 roll up and Upgrade the canonical to V5. Freeze the V4 and use V5.

### 00:25:00

Mitchell Tracy: If that's not working right now, it will be certainly by Monday. So, you guys should be good to go there. to make sure that you have a substrate to test on.

Michael Elliot: Is that just like a mock oxide alongside anvil?

Mitchell Tracy: No, that's the real deal. so, it's using AWS Enclaves but against the local anvil. Yeah. Yeah.

Michael Elliot: Okay, cool.

Mitchell Tracy: Yeah. Yeah. I didn't use Sepolia because with Anvil we don't need to wait for committee formation and for governance to go through and you can mock proof submissions as well. So yeah,…

Alvaro Rodriguez Villalba: It might be more difficult than for the app to test the migration.

Mitchell Tracy: it's way faster. Yeah, that's what I was I was worried about that, but I reasoned about it in that maybe we can just set up like NGO. I don't know how you guys say it. ingro, what I'm talking about? But like a reversal.

Alvaro Rodriguez Villalba: Yeah. Mhm.

Mitchell Tracy: Yeah, you probably just do that to get it going. Yeah. Yeah.

Michael Elliot: Although I think it worth adding into that same kind of logic or…

Michael Elliot: that the same test the ENS CCIP stuff like when the canonical roll up version changes which I'm guessing you're updating an anvil to be able to fail at that point.

Mitchell Tracy: So, I haven't touched that layer of contracts. We've just been doing the core oxide resistance,…

Mitchell Tracy: but yeah, it should be expanded to include the stuff that we're talking about with the fancy deposits. Exactly.

Michael Elliot: I guess in general like integration test for the entire migration flow.

Mitchell Tracy: Yeah. yeah,…

Mitchell Tracy: I guess I need to keep expanding this then to encompass that. But yeah,…

Alvaro Rodriguez Villalba: You will run into us as a dependency,…

Alvaro Rodriguez Villalba: right? Because we need to implement new deposit contracts.

Mitchell Tracy: So then maybe we don't have this. I think we should still shoot to have a very crystal clear understanding of the design here. we might not be able to do it but we should be able to look at something and say okay we need to do this then this and based on the existing designs for the deposits and withdrawals.

Mitchell Tracy: So then this still needs an owner.

Joe Andrews: I also think we need to test some of the PRF based stuff and just check that you can go back in on this new version works. I mean, there shouldn't be any issues there, but yeah, we just want to check bug.

Mitchell Tracy: I lost you, Joe. We just want to check. Yeah.

Joe Andrews: There's no bugs in the derivation path. If contract addresses it does feel like it's worth just verifying that both systems not the easiest way to do that but you may not have to do a full migration but we could just check PRF output is the same can't think of reason…

Joe Andrews: why it wouldn't be but

Mitchell Tracy: seems like pretty big lynch pin the PRF.

Mitchell Tracy: Okay, so who's going to figure out what the migration operations need to be?

Michael Elliot: I think there's knowledge about this kind of spread out across different people.

Theo Madzou: Yep.

Michael Elliot: I think at one point pretty deeply into the end to end flow and the different stages at which you want to not allow your deposits to get stuck but now with that the new version of oxide things have kind of changed a little bit so maybe there's some

Porco R: Yeah, I was going to ask which Oxide or Obsidion team should be owning it more or…

Mitchell Tracy: That was my understanding.

Porco R: less So yeah.

Michael Elliot: It's almost like a group effort because you've got layout and the exit stuff the understanding there and then you got the job deposit stuff and the understanding there and all the parts kind of I guess are important. Beautiful.

### 00:30:00

Theo Madzou: This is specifically for the upside, sounds like something that's going to especially

Mitchell Tracy: Yes, exactly. It's like you guys just need to understand which order of things you need to call period and kind of the UI that you'll present for the first thing would be just the cut and dry forgetting about the user what they see what all do I need what L1 and L2 calls do I need to make and then you figure out how to stitch that

Theo Madzou: spread out across the entire Obsidion team. So my core protocol now and…

Theo Madzou: myself in terms of it's touching everything.

Michael Elliot: Do we still need to call pause at all or…

Michael Elliot: is like the canonical roll up registry version going to be enough so it just becomes automatic because I'm imagine that's part of this process some kind of interactive thing that we like they're deploying a new portal obviously, but at that point, yeah, I guess I feel like I need

Alvaro Rodriguez Villalba: Yeah. when they playing the new

Mitchell Tracy: Yeah, I was just going to say the freeze bit. I think you can assume that as soon as the V4 rollup is no longer canonical, I would assume that you guys personally or specifically can make the freeze call.

Mitchell Tracy: 

Joe Andrews: It's permissionless, so some of them will just call it, I think. Yeah. I mean,…

Michael Elliot: I see.

Joe Andrews: if it requires all your team, I'd just give it to Mike can come back and expect

Michael Elliot: Sounds good.

Mitchell Tracy: All right.

Mitchell Tracy: That I think like you said this requires a bit broad understanding of all the other pieces. So I think that that's the big chunk of work. All right.

Mitchell Tracy: So scrolling down stealth tipped deposits. So this got documented here and Alvaro added Get a prettier view material at the bottom talking about what are these rough units of work. So I will just copy these just to run through The stealth deposit contract itself. I'm not sure if people have read this. Obviously this is like I said I don't really want to go through these here.

Mitchell Tracy: But this does a good job of explaining what is needed and it's not too far of a deviation from what we have. and so then when I look at for example two to three days like that I interpret that as this should be pretty much done in two to three days. call it three. so then let's go to deposit contract.

Mitchell Tracy: And then I'll just write these all out. This is a big one, the name registry itself. And so, Alvaro, correct me if I'm wrong here, but these can roughly be worked on in parallel.

Mitchell Tracy: So for example, if we had three people distinct, we could tackle these.

Alvaro Rodriguez Villalba: Yeah. Yes,…

Alvaro Rodriguez Villalba: there are some dependencies but not huge. You can probably assume some interfaces based on the document.

Mitchell Tracy: All Awesome. Yeah.

Alvaro Rodriguez Villalba: There is one that is not doable in parallel that is the actual integration in the app. Yeah.

Mitchell Tracy: So just to kind of run through and tag these just for So this is pure L1 development, Same thing here. L1 dev. this is Noir.

### 00:35:00

Alvaro Rodriguez Villalba: Not script.

Mitchell Tracy: Yeah, this is like Web2.

Alvaro Rodriguez Villalba: Yeah. Yeah.

Mitchell Tracy: And I'm sorry I missed that,…

Michael Elliot: There's a slight change on the L2 contract for the message hash for the stealth deposit contract,…

Michael Elliot: but it's just a matter of inter making the interface compatible with whatever.

Alvaro Rodriguez Villalba: And it should be a very very small contract.

Mitchell Tracy: but I'll come back.

Michael Elliot: I feel like we should also figure out a good name for this which is related to the name registry, but it's like this stable identifier that maps to the user entry and then the maps to the stable identifier. So you can rename tags in the future is the idea and I can have other mappings in the future as well for an account like a

Alvaro Rodriguez Villalba: Yeah, that would be in the name registry.

Alvaro Rodriguez Villalba: The second ask. but yeah, it shouldn't be a huge amount of work. So it's not a problem.

Mitchell Tracy: Okay.

Mitchell Tracy: So then let me put back your notes. Yeah. So, these two agreed this is a two-week effort. And this is part of the reason why I wanted Randy to be in this meeting. because this is something that obviously at least the DevOps side I would want his brains on. if not, I don't know how interested you are in the actual resolver relayer itself, Randy Slash, what kind of time you have, so, maybe let's start there because those are the biggest ask.

Mitchell Tracy: And I know I'm just kind of dropping this on you without I'm not assuming that you've read this, Randy, but these two services are it's exactly what we have for so the very high level. We have one service that resolves users names and then another that just relays transactions on their behalf. and so yeah, my wanting for you to be in here and involvement is as you know, there's a lot of backend services that are running. These are two that are also important.

Mitchell Tracy: And so that's something that I would hope in the second week of their development. something that you have a hand in making sure that they have a stable CD pipeline for

Joe Andrews: Just one thing on these definitely the relay and potentially the resolver they need to be designed so I can run this myself. Obviously we may not support that for the resolver on day one but if there are things we're doing that obviously we're running it and we're okay to run it for the resolver.

Joe Andrews: it needs kind of good devops for the relay we should only be running this doing it and then even then Andre probably happy but I think a lot more of the work the devop side for the relay is how do you have a one line script runs this and you configure it with a private key and it makes you because we're going to post this, we're going to post it to people and say, "Let's my app

Mitchell Tracy: Your messaging is coming through,…

Mitchell Tracy: Joe, but your audio is bad.

Randy Quaye: So these are the same backend services we have been working with,…

Randy Quaye: I'm probably looking at Michael now just because we've already shared.

Randy Quaye: So these are not some news.

Michael Elliot: Yeah. Yeah.

Michael Elliot: They just need some slight tweaking. the logic that the relay had before where it was monitoring for addresses stealth deposits that are ready to go. that logic kind of now lives actually in the resolver. it might even break it out into a separate actor called the broadcaster. and so it's the only one that knows about the stealth addresses that were ved. So it basically monitors and once it finds one that was resolved so that had an actual deposit come through was both resolved and…

### 00:40:00

Michael Elliot: had a deposit come through. It'll then broadcast it to say L2 just publicly.

Michael Elliot: it wouldn't reveal any details about the address, but it'll be like a message that is then usable by a relayer that will see it and then pay the transaction fee to relay it from the stealth address on L1 through the portal up to L2. yeah, I mean someone needs to run it. It could be anyone.

Randy Quaye: And we'll be running one of those relayers at least right an instance of them.

Randy Quaye: So we fine.

Michael Elliot: But is it exactly

Randy Quaye: So for the relay service we want to build it out so that we can run one. But that's Joe's point about anyone can then run some deployment script to build out well to host a version of the relayer themselves.

Joe Andrews: Yeah, the ideal legal outcome is we run the resolver/broadcaster. Ideally, we can have some docs on that in case someone wants to change that, but that is a default in the app. The relay is broadcast to a public channel and we actively want to encourage other people to run this. and if we had one or two commitments that someone was going to run it, we would not run one. so I think the work is slightly flipped in terms of the relay.

Joe Andrews: The relay is like a sequencer de or a prover node. and we need to provide documentation as such.

Randy Quaye: Has there already been consideration in the re layer for…

Randy Quaye: because I looked at this a long time ago, but last time I did it was very much like a singleton. Does the relayer know that there are other relayers which I'm guessing is your primary end state today it doesn't

Alvaro Rodriguez Villalba: Anybody can run a relay.

Randy Quaye: All right.

Alvaro Rodriguez Villalba: So there might be multiple of them and they can front run each other. That's one of the problem areas of that.

Michael Elliot: currently there's no coordination.

Michael Elliot: Also the logic for the relay the current implementation it basically has a bunch of because it was part of the resolver previously. It has all of the different stealth addresses that resolver ever resolved and then it currently monitors each address separately but that needs to be slightly refactored so that it's going through every block and then it's efficiently indexing all the stealth addresses. And this is another broadcast actor by the way, not anymore. The real layer is just a really dumb bit of logic that just looks on at some So an public contract for stealth addresses that are ready to go and then just pays the transaction fee on L1 and it could also be an XMTP channel so essentially a one to many broadcast but that's kind of like a point it just goes aware of these stealth addresses from the broadcaster and then it can go and pay the fee itself.

Michael Elliot: We can have a call later on around if it helps to go over this.

Randy Quaye: Okay,…

Randy Quaye: that's fine. Cuz I think yeah, the broadcaster is fine, but the relay is slightly divergent from what I'm building for in staging. so yeah, let's talk about the offline.

Michael Elliot: Yeah. It's just calling it's just deploying it and…

Joe Andrews: I guess we should just do some sanity checks that if there's two airs running on test net that they don't break each other like that but you can't get to a broken state and that's probably good enough. It's fine if they don't all get the money but it shouldn't break if a transaction fails something like that.

Michael Elliot: yeah and then also sweeping it a second time…

Alvaro Rodriguez Villalba: It will revert. Yeah.

Michael Elliot: where the knots increases. so there's nothing left to sweep. It'll just be sweeping nothing. So maybe we have to revert if there's nothing to sweep.

Mitchell Tracy: Okay, so I've copied in all the rest of the work. I flipped up as you guys were talking the withdrawal design doc. Leila has a different representation here, but you can see that there's roughly two chunks of work which corresponds to the happy path can kind of be done in what looks like one week and then full integration with the rest of the stack testing nailing down governance which is something that I will put that down for myself over

Mitchell Tracy: But for completion there. So I have for next week implementation of the happy path and since this is L1 development plus thumb at least work on the prover node. Yeah, Leila …

### 00:45:00

Leila Wang: Yeah. Wait.

Mitchell Tracy: I thought somebody started to speak. I thought that it was going to be I wasn't looking at the screen. but L1 development and then an Aztec node development. and then a last just Web2 processor. Yes. So,…

Leila Wang: Yeah, that's the same as deposit. if we want to run the process ourself and…

Mitchell Tracy: right. Right.

Leila Wang: have to set up the infrastructure.

Mitchell Tracy: Yeah. Jack Yep.

Joe Andrews: This should be the same relay as in you should tell people to run one relay and…

Joe Andrews: it should do both of these things. And so I would kind of coordinate with whoever's doing the deposit one and put it in there because again we won't run this. This is actually the worst one to run because it's doing withdrawals.

Mitchell Tracy: Sounds Okay. So, let's start putting some names on here. Leila, am I okay to put you here?

Leila Wang: Yeah,

Mitchell Tracy: And then if I come back up now, let me flip back to. lazy claiming this I feel bro is this like …

Mitchell Tracy: what do you have a take on what you thought you would be best suited for as far as development here across these guys?

Alvaro Rodriguez Villalba: Me I could work on anything of that.

Mitchell Tracy: Yes. Sure.

Alvaro Rodriguez Villalba: Yeah. Jan for example might be best to work on lazy claiming because he's faded but I can also do it no problem. but I don't mind maybe the infra part is the part that I know less about. So maybe L1 stuff or…

Mitchell Tracy: Yeah. Yeah.

Alvaro Rodriguez Villalba: L2 stuff or more stuff…

Mitchell Tracy: Jan is here.

Alvaro Rodriguez Villalba: but I

Mitchell Tracy: Jan is out He's here Friday. So, let's put him there and then hit deposit. Yeah. So, this is the big one, right? Yeah. Jump.

Joe Andrews: just on the lazy claiming. I'm sure this has been checked, but I had a small panic about it and I couldn't figure out if it would do it, but what happens if you've not claimed and the rollup is frozen?

Alvaro Rodriguez Villalba: There is escape door for that.

Joe Andrews: And it takes that into account already.

Alvaro Rodriguez Villalba: Yeah. Yeah. There are multiple escape doors and…

Alvaro Rodriguez Villalba: one of it is unclaimed message.

Joe Andrews: …

Joe Andrews: we'll just have to coordinate with the migration flow that there may be multiple proofs that the app needs to send depending on…

Alvaro Rodriguez Villalba: Yeah. Yeah.

Joe Andrews: what state the user makes sense.

Alvaro Rodriguez Villalba: But that already happened, Because it could freeze while a deposit was in flight in the past.

Joe Andrews: Nice. Yeah.

Mitchell Tracy: Okay.

Mitchell Tracy: Running out of bodies. All right. So then it is just a question of can we find and so maybe I'll come back up here on the Obsidion team side you guys are full on this UX design and making sure that I don't have an understanding of

Mitchell Tracy: is everybody booked and…

Joe Andrews: Sorry, there's Yeah,…

Mitchell Tracy: busy? Yeah.

Joe Andrews: there's things on here that are not listed that Obsidion definitely needs to do,…

Mitchell Tracy: Yeah. Sure.

Joe Andrews: the claim and the deep link website, the kind of like actual CCIP websites. I think getting all of that working on a dev domain should be a priority.

### 00:50:00

Mitchell Tracy: Yeah.

Joe Andrews: So before that people try and take on more stuff just I think we should allocate that out that Yeah.

Mitchell Tracy: Absolutely. can you relist those for me? that's just what I wanted to understand is …

Joe Andrews: Yeah. I guess yeah Mike probably have to help me here…

Mitchell Tracy: what are people responsible for?

Michael Elliot: Is this the first as the fallback for the deep link?

Mitchell Tracy: What are those things?

Joe Andrews: but there's a few things So currently if you click on a payment link nothing happens and you have to kind of manually put it in the app. So we need a link website that works on a desktop and mobile and has flows that it may say not supported yet but it at least doesn't dead end people. so we need that for kind of the payment links. We probably need the contact version as well.

Joe Andrews: If I go to zk.money, does it show a mini page? these are not that hard, but there's a lot of zk.money.

Michael Elliot: Yeah. Yeah.

Michael Elliot: We're designing that page as a call back.

Joe Andrews: Yeah. Yeah.

Michael Elliot: And this is also the one that you share with the QR code if you have share. and…

Joe Andrews: So I think Yeah.

Michael Elliot: then also sorry enough for it.

Joe Andrews: So I guess Go ahead. No, we got lag. You go. Yeah. as it's a deep share code support and…

Michael Elliot: Go ahead.

Joe Andrews: then anything that's needed to actually get CCIP working on a test version.

Joe Andrews: I think maybe it's not possible like you said but yeah do you think we can get dev.zk.money to resolve somewhere or not? Yeah.

Michael Elliot: Yeah. Yeah.

Michael Elliot: I think this is also part of the work Ry's doing with the staging account. So I think hopefully that should be done this week. I guess it's already Friday. this should be done soon, I imagine.

Joe Andrews: Okay. Yeah.

Michael Elliot: And the deep link support as well. there's I think a fallback page they're showing for payment links. So what I mean this is a payment link get the app for example something simple like that this would go somewhere I guess zk.money or link.dev.z

Michael Elliot: at And the URL structure also nailed down…

Joe Andrews: And So,…

Michael Elliot: which I think is already the case but just to have one last pass over it to ensure it's like robust and future proof.

Joe Andrews: So, there's URL structure, deep link share code support, and CCIP enabled, and then the campaign hooked up and working on testnet. Yep.

Michael Elliot: Yeah. Yeah. That covers it. So when you say working on test the campaign on staging right the launch campaign.

Mitchell Tracy: And are these all due?

Michael Elliot: Yeah. Yeah. We're aiming for about 1 of July to get that ready or to do that. So yeah, getting on stage first would be great to test it.

Mitchell Tracy: These can be done next week. Is that what I'm understanding? Or how should we break this up?

Michael Elliot: The only one that's kind of separate, unrelated is the launch campaign one.

Mitchell Tracy: Okay.

Michael Elliot: So the campaign working on test net still important, but that's a separate thing. And then yeah some of these are kind of simple and some are not. But also that the blocker for CCIP support and some of the hosting of this is the staging account to some extent but then also just getting an actual version up. I think those are actually very more or…

Michael Elliot: less easy to do once they're designed they're ready for them.

Mitchell Tracy: Yeah, it's a who owns these

Randy Quaye: So CCIP stuff at least for the blocker you can put my name against that's also blocked on migrating the domain Joe.

Randy Quaye: So, I've got all the details I need except a phone number for the registrant and a name.

Randy Quaye: Okay.

Joe Andrews: Can you just make it up? I mean, it's like Yeah, it feels Yeah.

Michael Elliot: It's privacy taken anyway.

Michael Elliot: So it's not going to show up in results.

Joe Andrews: Yeah. Yeah. I think just make something up. I realized I need to turn off the domain lock. So, let's just after this call do the actual transfer. …

Michael Elliot: Also for the name I think you can just use domain administrator like a general purpose like a role generally works.

Joe Andrews: yeah. Yeah, the code I sent you probably won't work. So, once you're ready to go, just ping me and I'll do the transfer again.

### 00:55:00

Randy Quaye: Yeah, that's fine. After the call, we can jump on and…

Randy Quaye: I think staging is deployed So now we should be able to transfer the domain and then I think you have to go to expedite it so it finishes within the next couple days.

Joe Andrews: Yeah, I just did a load to the foundation and…

Joe Andrews: they went through in half half an hour. So, we should be good. I guess it's that the resolver is deployed against testn net and…

Mitchell Tracy: CCIP support…

Mitchell Tracy: then I don't understand what is the deliverable here. Yeah.

Joe Andrews: we can type on Sepolia go.zk.money and…

Theo Madzou: Stick it.

Michael Elliot: Yeah, this doesn't exist.

Joe Andrews: it will resolve against it.

Michael Elliot: It just need Lambda and deploy to the account on AWS.

Randy Quaye: it will be in the product account DNSSEC. So the IaC is ready for that. Once we do the transfer to the product account of the domain, I'll just use the Route 53 native DNSSEC and then we should be good to go.

Randy Quaye: 

Michael Elliot: yes I think the way we want to use staging for this…

Michael Elliot: but the way you need to delegate on the production account a DS entry for zk.money to point to the keys on so I'm not sure if terraform can do

Michael Elliot: there may be a manual step involved.

Michael Elliot: Yeah, it might get a bit messy but maybe you can support it.

Randy Quaye: No. Yeah,…

Randy Quaye: I think we can do it on the IaC. so we just need the owner address that we'll use in the DS record and then I can set up the DS record itself with Terraform.

Mitchell Tracy: And how is this different from this? this sounds like once we have the DNS stuff and…

Mitchell Tracy: we have this then it should just be plug and play like it just works.

Michael Elliot: Yeah. …

Michael Elliot: the endpoint will be Yeah,…

Michael Elliot: the end point can be configured in advance. So that's fine in the country.

Mitchell Tracy: …

Mitchell Tracy: who's owning this?

Joe Andrews: It's slightly different, Because if I go to my share QR code page, if you go to jo.zk.money, it needs to connect the CCIP resolver to show an address and…

Mitchell Tracy: Mhm.

Joe Andrews: 

Joe Andrews: something that someone can do. But that there's a UI almost and we can wait for Maria to do designs…

Mitchell Tracy: Right. For sure.

Joe Andrews: but it just feels like it's worth getting to a point where we have a very basic page out on all of them because there's a lot of infrastructure that needs building. So I would probably just try and make it a goal that we have all the basic flows working. They can look terrible in terms of UX but at least then it's working. so I think the actual ask on this one would get a name subdomain share sheet page working and make it look like Fluidkey where it actually resolves the addresses and then when Randy has done his work the two should connect to each other and I guess the same for deep links and payment links we can just have a bad looking page but at least Yeah.

Michael Elliot: The main thing is code that is each time you refresh the page that uses the exact same ENS CCIP resolution as a wallet Yeah,…

Mitchell Tracy: So, I don't want to waste our time, but I'm still not perfectly clear if we want to demo this next Friday or whatever it is, like what these specific things are, but I think that's okay. I think I put just your name here, Michael. and…

Michael Elliot: that's fine.

Mitchell Tracy: so if we can just specify here or elsewhere what we actually should see when we run through this just so that when we check back this

Joe Andrews: Yeah, I think the main goal should be if possible we should try and get all happy path flows of the app working on test net and so we shouldn't have anything that's kind of still like to do if we have a really successful week next week. It doesn't have to look good, but you should be able to follow links and follow share sheets and kind of see at least the core functionality working.

Michael Elliot: Also to clarify,…

Michael Elliot: it'll be dev.zk.money, So it'll be like Joe.dev at money.

Joe Andrews: Yeah. Yeah.

Mitchell Tracy: That's what I thought.

Mitchell Tracy: Okay.

Joe Andrews: If that's too hard, just put it on another domain and as if Yeah.

Michael Elliot: So yeah, Brandon, we have ckmoney.dev dev if that makes it easier for whatever reason cuz the names name the registry the registrar can delegate straight to the staging account's production one's done production that's the main idea

Randy Quaye: Just quick question. My So why can't this be joezk.money directly? I'm a bit fuzzy on the CCIP protocol. Shouldn't it just be that once? Yeah, but the separation should just be on the network, Sepolia versus mainnet. we'll talk offline, but I don't know how I think it actually complicated to do this because we'll have to create a separate chain for dev.zk.money

### 01:00:00

Randy Quaye: m money versus z just zk.m money where if we do it once for zk.m money this okay yeah I'll look into

Michael Elliot: I'm not sure…

Michael Elliot: maybe you can differentiate when the requests come in if it's from Sepolia versus from mainnet. if you can differentiate then maybe we just use the zk.money that solve it then we can scope it by chain ID or whatever it comes through.

Mitchell Tracy: And so This is something that the whole Obsidion team is going to be dedicated to and…

Mitchell Tracy: like Theo, Porco, Maria, Michael. Okay.

Michael Elliot: Yeah I'll say that's accurate. The challenge might be…

Joe Andrews: I'll do three of them there's three of them…

Joe Andrews: though Mitch so there's the share code support and deep link support which are all so there's three things the app needs to yeah they're not all CC IP related but yeah okay so Maybe make a

Mitchell Tracy: Yeah. Yeah. Oops. No,…

Michael Elliot: if you go to jo.ca.money is going to be resolving the QR code on that page. Is it resolving it for support or is it resolving it for mainnet? yeah, we can talk about that later on. I've actually got to bounce off the call, guys, because I've got to get dinner before it closes. Say it.

Mitchell Tracy: all good. Yeah, I think we're good. We just need to figure out on these sides who's going to do this work. And I think that that's something that I can actually take offline because I think that we've reached capacity here as far as people on the call. But all right, I'll clean this up just a little bit more.

Mitchell Tracy: make sure that I understand what all we're signed up for next week. But this sounds great. It's a lot. so yeah,…

Joe Andrews: Yeah,…

Mitchell Tracy: ambitious. Yeah.

Michael Elliot: Thanks guys.

Joe Andrews: feels good to have everyone working on this. people just flag if they have concerns about anything and hopefully we can solve it. But yeah, it's great to see the progress. Congrats everyone.

Mitchell Tracy: All right. Have a great weekend.

Randy Quaye: Look

Joe Andrews: See you.

Mitchell Tracy: See you.

### Meeting ended after 01:02:57 👋

*This editable transcript was computer generated and might contain errors. People can also change the text after it was created.*


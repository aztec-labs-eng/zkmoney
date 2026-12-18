# Terms of Use

Last updated: 18 December 2026

Please read the following Terms of Use (the “Terms”) carefully before downloading, installing,
using, interacting with or accessing the website at zk.money (the “Site”), any desktop and/or mobile
applications made available by Obsidion Labs (as defined below), including, without limitation, via
the Apple App Store and the Google Play Store (each, an “Application”), and the tools, products, and
services (provided through any Application, or otherwise), including any and all content, features,
functionality and all information submitted through them (together with the Site and any
Application, the “Services”). These Terms constitute a binding agreement between you, whether
personally or on behalf of an entity you represent (“you,” “your,” or “user”) and Obsidion Labs
Limited (“Obsidion Labs”, “we”, “us”, “our”). Your viewing, downloading, installing, access and use
of, or interaction with, the Services constitutes your agreement to these Terms and our
[Privacy Policy](/privacy-policy), and any other additional terms and conditions and policies
referenced herein or made available by us or through our Services. You understand that these Terms
govern all aspects of your relationship with Obsidion Labs. If you do not agree to be bound by these
Terms, you must not download, install, access, view, interact with or use the Services.

NOTICE: THESE TERMS CONTAIN A BINDING INDIVIDUAL ARBITRATION AGREEMENT AND CLASS ACTION WAIVER IN
SECTION 19. THIS AFFECTS THE REMEDIES AVAILABLE TO YOU AND YOUR RIGHTS WITH RESPECT TO ANY “DISPUTE”
BETWEEN YOU AND OBSIDION LABS AND MAY REQUIRE YOU TO RESOLVE DISPUTES IN BINDING, INDIVIDUAL
ARBITRATION, AND NOT IN COURT. PLEASE READ THIS ENTIRE AGREEMENT, INCLUDING THAT SECTION, CAREFULLY.

## 1. Changes to these Terms

We may update, amend, alter, or modify these Terms at any time in our sole discretion. All changes
are effective immediately when we post them on the Site or within the Application, and apply to all
access to and use of the Services thereafter. Your continued access or use of any of the Services
following such changes to these Terms shall indicate your acknowledgement of and your agreement to
be bound by them. You are expected to visit this page or review these Terms within the Application
periodically so that you are aware of any changes. If you do not agree to the amended Terms, you
must stop using (and, where applicable, uninstall) the Services.

## 2. Eligibility

The Services are intended only for users who are eighteen (18) years of age or older. By accessing
or using any of the Services, you represent that you are at least 18 years of age and have the full
right, power, and authority on behalf of yourself or the entity that you represent to bind yourself
and comply with these Terms.

You may not access, view, interact with or use the Services if you are a resident of the United
Kingdom.

## 3. zk.money

The Services may provide you with access to certain functionalities including the use of oxide and
zk.money (collectively “zk.money”). zk.money is a non-custodial, permissionless software
infrastructure that users can use to enable digital transactions, including stablecoins such as DAI,
cryptocurrencies, tokens, and other blockchain-based assets (collectively, “Digital Assets”).

### Key Infrastructure Components

**Oxide Protocol.** Oxide is a protocol that runs "alongside" the Aztec Network that provides an
independent layer of security against vulnerabilities in the Aztec Network's proving system. It
requires that users simulate the Aztec Network transaction they intend to perform, such as a
transfer within the Aztec Network or a withdrawal to Ethereum, and send the results of that
simulation to an AWS Nitro Enclave which returns a signature attesting to the validity of the
operation. If the Aztec Network moves to a new rollup, anyone can freeze the portal. Users can then
recover their Digital Assets from the portal on Ethereum, with a proof from their wallet and a
signature from an Oxide Enclave. Anyone can run an enclave. See
<https://github.com/aztec-labs-eng/oxide/blob/main/README.md> for a technical description of the
Oxide protocol. Oxide is composed of the following key components:

- **Oxide Enclaves.** Verify transaction inputs and outputs against the Aztec state as a
  second-factor of authorization. Oxide Enclaves never receive users’ signing keys.
- **Provers.** Provers are generic provers of Aztec blocks.

**zk.money Protocol.** zk.money is a non-custodial private Digital Asset protocol that runs on top
of Oxide. zk.money is composed of the following key components:

- **ENS Handles.** Users may set up ENS handles through oxide, which includes setting up an ENS CCIP
  subdomain.
- **Segregated Incoming Payment Address (“SIPA”) Resolver.** Gives anyone who sends to a handle a
  fresh deposit address. The Resolver never holds funds and cannot redirect users’ transactions.
- **Credentials.** Users’ credentials may be set up through an authenticator that supports
  pseudo-random function (“PRF”), including, but not limited to, Passkey, Apple’s native
  implementation, Google Password Manager / Android’s native implementation, and 1Password.
- **Links.** Users have the ability to send Digital Assets through links using recipients’ smart
  contract addresses or ENS handles (the “Links”). Recipients may claim sent Digital Assets by
  proving ownership of that identifier. Users will also be able to send links that may be claimable
  by anyone with the link and also use links to receive Digital Assets. Obsidion Labs does not
  custody Digital Assets or control Links’ intended recipient.
- **Requests.** A user may request that a certain amount of Digital Assets be paid. These requests
  are sent to a contact via XMTP or as a shareable link.

For further information on zk.money, including without limitation on the Savings functionality,
please refer to <https://docs.zk.money/> (“zk.money docs”). In case of any technical description
inconsistencies between zk.money as described in these Terms or zk.money docs, the zk.money docs
shall prevail at all times.

### Key Features of zk.money

- **Non-custodial.** zk.money is non-custodial and self-directed. Obsidion Labs does not custody or
  control users’ Digital Assets, nor does it have access to or hold private keys. We are not a
  counterparty to transactions that are conducted through zk.money. We cannot access, transfer,
  recover, reverse, or freeze your Digital Assets on your behalf. You are solely responsible for
  correctly identifying intended recipients of your Digital Assets.
- **Non-controlling.**
  - zk.money smart contracts are not upgradeable at the discretion of Obsidion Labs, or any other
    party. Where any upgrade mechanism exists, it: (a) is limited to security patches, bug fixes,
    and infrastructure enhancements; (b) requires multisig authorization and cannot be exercised
    unilaterally by any single party; and (c) does not give any party the ability to access, freeze,
    seize, or redirect user funds.
  - zk.money functions solely as infrastructure. Obsidion Labs is not a party to, or required to
    execute or facilitate, any transfer between users; transfers occur directly between users
    through the operation of software.
  - Relayer functionality, where used, may be operated by independent third parties, including users
    themselves. Obsidion Labs does not operate a relayer, control relayer selection, or profit from
    relayer activity.
- **Transaction Limits.** Transactions conducted through immutable smart contracts and associated
  with zk.money may be subject to limits on transaction volume, value, and frequency (the
  “Transaction Limits”). The per-transaction Transaction Limits on deposits, transfers, and
  withdrawals are capped at five thousand dollars (US$5000) per transaction. Daily Transaction
  Limits for aggregate deposits are capped at one hundred thousand dollars (US$100,000) per day.
  These transaction limits are coded into the zk.money smart contracts and are not changeable. For
  more information, please see <https://docs.zk.money/docs/limits>.

## 4. Intellectual Property Ownership

You acknowledge and agree that all legal right, title and interest in the Services and their
contents, features, and functionality (including, but not limited to, all information, software,
text, displays, images, video, and the design, selection, and arrangement thereof) and other
third-party content, are/may be owned by Obsidion Labs, its licensors, or other providers of such
material and are protected by the British Virgin Islands and international copyright, trademark,
patent, trade secret, and other intellectual property or proprietary rights laws.

Subject to your compliance with these Terms (including, without limitation, with Section 12 with
respect to any Application), we hereby grant you a limited, personal, non-exclusive,
nontransferable, non-assignable, non-sublicensable, revocable license to access and use the Services
(and, with respect to any Application, to download, install, and run a copy of the Application on a
compatible device that you own or control) for the limited personal, non-commercial purpose it is
provided to you, solely in accordance with these Terms. This license is effective until terminated.
We may terminate or suspend any or all portions or features of the Services at any time and for any
reason or for no reason with no liability to you. Except for the limited license provided in this
Section, nothing in these Terms grant you any right, title, or interest in or to any intellectual
property rights in or relating to the Services. There are no implied licenses granted under these
Terms unless expressly stated in these Terms.

By using the Services, you grant us a limited, non-exclusive, sublicensable, worldwide royalty free
license to use, copy, modify and display any content you provide to us or that you post on or
through any of the Services solely for our business purposes, including but not limited to the
purpose of providing the Services for so long as is necessary to do so.

Obsidion Labs and zk.money’s name, and all trademarks, logos, taglines, service names, designs, and
slogans on the Services are trademarks of Obsidion Labs or its affiliates or licensors. You must not
use such marks without our prior written permission. All other trademarks not owned by us that
appear on the Site or in the Services (including any Application) are the property of their
respective owners, who may or may not be affiliated with, connected to, or sponsored by us.

## 5. No Responsibility for Wallets or Digital Assets

You may be required to connect your self-custodial, self-hosted digital asset wallet (“Wallet”) in
order to access the Services. You acknowledge and agree that we cannot control, provide guarantees
for, or access your Wallet, Digital Assets, or its private keys and that you are solely responsible
for your Wallet security and familiarizing yourself with it and its safety and security features,
including any private keys and passwords associated therewith. You should consult the terms of
service provided by your Wallet provider to understand your rights and responsibilities as they
relate to your Wallet. This also means that we are unable to assist with transactions: please be
vigilant in interacting with Ethereum or Aztec or any other immutable blockchain technology. You are
solely responsible for transactions involving your own Digital Assets, and we expressly disclaim any
liability for any losses or changes in value of your Digital Assets in connection with your use of
the Services.

## 6. Acknowledgement and Assumption of Risk

### General

Blockchains and their attendant technologies involved in using any Services are novel,
technologically complex, and involve inherent risk, protocol upgrades and other technological
mechanisms may contain bugs or security vulnerabilities that may result in loss of functionality and
ultimately of funds, and the Services involve technological innovations such that the results of
usage of or interaction with them depend on factors beyond our control, including but not limited to
network health, congestion, latency, incentives, user configuration settings, operation of third
party software or hardware, wallet or account compatibility, protocol upgrades or forks, the
activities of searchers, block builders and others. You acknowledge and agree that there are risks
associated with using the Services. You should also familiarize yourself with the risks involved
with transacting on blockchain networks, including but not limited to smart contract
vulnerabilities, front end vulnerabilities, hacks, phishing attacks, social engineering attacks,
risks of losing access to Digital Assets due to loss of private keys, Digital Asset volatility, and
transaction irreversibility. You understand that like any other software, the Services could be at
risk of third-party malware, hacks or cybersecurity breaches. You agree that it is your
responsibility to monitor your Digital Assets, Wallet, and account regularly and confirm their
proper use and deployment consistent with your intentions. We do not and cannot guarantee the
security, performance, or reliability of the protocol, or any associated blockchain networks,
protocols or tools. We do not authorize, control, or endorse the purchase or sale of Digital Assets
and are not liable to you for any losses that you may incur in connection with purchasing or selling
Digital Assets.

### Application

With respect to any Application, you further acknowledge and assume all risks associated with using
desktop or mobile software and devices, including: (i) lost, stolen, damaged, jailbroken, rooted, or
otherwise compromised mobile devices; (ii) unauthorized access to your device or biometric
authentication (such as Face ID, Touch ID, or fingerprint unlock); (iii) uninstalling the
Application, clearing local device storage, or mobile operating system updates that affect local
data, Passkeys, or PRF authenticators; (iv) delays, failures, or non-delivery of push notifications
or deep links; and (v) the suspension, restriction, delayed approval of updates, or removal of any
Application by Apple, Google, or any other application distribution platform, which is outside our
control.

### Savings

Savings is not a bank account and has no bank deposit insurance, including FDIC insurance or EU
deposit-guarantee protection. You may lose some or all of your funds. Risks include stablecoin
depegging, smart-contract defects, collateral losses, vault curation or governance actions, protocol
changes, liquidity constraints, portal freezes, unavailable infrastructure and lost credentials.
Returns are generated by underlying third-party vaults, including Sky Protocol, Morpho and any other
supported protocol vaults (“Savings Network Vaults”). Rates are variable, can fall to zero, and are
not guaranteed by zk.money or Obsidion Labs. Fees may exceed returns. Protocol governance or vault
curators can change parameters, adjust rates, or upgrade underlying smart contracts. Deposits into
and withdrawals from the Savings account depend on Aztec proofs, portal co-signatures and Ethereum
transactions; they may take around 40 minutes, but may take materially longer and/or become stuck.
For further information and risks, please also read and understand the following before using
Savings:

- in respect of any Sky Protocol Savings vault(s), Sky’s
  [terms of use](https://docs.sky.money/legal/skybase-international/terms-of-use) and
  [user risks](https://docs.sky.money/legal/skybase-international/user-risks);
- in respect of any Morpho-related Savings vault(s), Morpho’s terms of use, legal disclaimer and
  risk disclosures as well as Steakhouse Financial terms of use (for Steakhouse-curated vaults); and
- in respect of any other Savings Network Vaults, the applicable terms of use, disclaimers and risk
  disclosures.

You are solely responsible for conducting your own independent due diligence on any Savings Network
Vault, including its underlying protocol, curator, terms, and risks, before depositing funds.
Third-party links and disclosures are provided for convenience only; zk.money and Obsidion Labs do
not verify, endorse, or guarantee their accuracy, completeness, or ongoing availability. Using any
Savings Network Vault notwithstanding an expired, broken, outdated, or incomplete link or disclosure
is strictly at your own risk.

### Cross-Chain Transfers

The Services may allow you to withdraw Digital Assets to, or deposit Digital Assets from, supported
blockchain networks other than Ethereum through Across Protocol, a third-party cross-chain bridge
that operates independently of Obsidion Labs, or any other bridge we may support (each, a “Bridge
Provider”). For a withdrawal to another network, your Digital Assets are released on Ethereum to a
single-use smart contract that may swap them into another stablecoin (such as USDC or USDT) and
deposit them with the Bridge Provider, whose independent relayers deliver them on the destination
network. Obsidion Labs does not operate, control or guarantee any Bridge Provider or its relayers,
does not custody Digital Assets in transit, and cannot reverse, redirect or expedite any cross-chain
transfer.

Cross-chain transfers carry additional risks, including smart-contract defects in a Bridge Provider
or on the destination network, delays, a Bridge Provider’s relayers not filling a transfer before it
expires, swap slippage, stablecoin depegging, and the permanent loss of Digital Assets sent to an
incorrect address, an unsupported network or an address you do not control on the destination
network. If a transfer expires unfilled, the Digital Assets may be returned to the single-use smart
contract on Ethereum in the swapped stablecoin rather than DAI, and you may need to recover them
yourself, including by paying network fees. The amounts and addresses of cross-chain transfers are
publicly visible on each blockchain involved. Your use of a Bridge Provider is also subject to its
own terms, including, for Across Protocol, the Across
[terms of service](https://across.to/terms-of-service) and
[privacy policy](https://across.to/privacy-policy).

Transfers between Ethereum and other networks are carried out by Across Protocol, a third-party
bridge run independently by Risk Labs, and by Across’s independent relayers. They are not carried
out by zk.money or Obsidion Labs Limited. Once you transfer to Across, zk.money can’t speed up,
reverse or redirect the transfer.

If a transfer isn’t completed, any refund is made under Across’s terms. For withdrawals, the funds
are returned as USDC or USDT to a single-use contract on Ethereum, and you recover them from the
Activity tab on zk.money, paying Ethereum network fees.

Cross-chain transfers are governed by zk.money’s Terms of Use and by the
[Across Terms of Service](https://across.to/terms-of-service), which you accept directly with Risk
Labs. The Across terms have their own governing law, arbitration and class-action waiver. Across
collects and uses data under its own [Privacy Policy](https://across.to/privacy-policy), including
your IP address, device and browser details, and the networks, addresses and amounts of your
transfer.

## 7. Representations

You represent and warrant that (i) you are solely responsible for (a) properly configuring and using
the Services and for taking appropriate action to secure your data and devices (including your
mobile devices and operating systems) when doing so, including without limitation, financial
information, Digital Assets, authentication service passwords and data (e.g., Passkeys), backups of
credentials, and private keys, (b) verifying the details of any transaction submitted through the
Services, (c) verifying recipient information (including, but not limited to, ENS handles, smart
contract addresses, and, for cross-chain transfers, the destination network and address), and (d)
withholding, filing, collecting, reporting, and remitting all taxes, duties and other governmental
assessments associated with your Digital Assets and activity in connection with the Services; (ii)
you have read and understand these Terms; (iii) you are eighteen (18) years of age or older; (iv)
you have the financial and technical sophistication to properly use, access and interact with the
Services and that you understand the inherent risks of blockchain technology, Digital Assets, and
smart contracts, among other related technologies; (v) you do not have a right against us to request
a refund for any Digital Asset; (vi) you are using and accessing the Services on your own initiative
and are responsible for compliance with all laws, including your local laws; (vii) all use and
interaction of the Services is entirely at your own risk; (viii) the Services may not be available
without interruption or for any particular duration, and we shall not be responsible for any losses,
damages, costs, expenses, lost opportunities or other harm suffered by you in connection with any
interruption or termination of the Services; (ix) you are solely responsible for any fees relating
to transactions on any blockchain, including any transaction (or "gas") fees, as well as any mobile
carrier, wireless data, SMS, or roaming charges incurred in downloading or using any Application.
You further acknowledge and agree that use of the Services may carry financial risk. You understand
that blockchains and the applications built thereon are inherently risky and highly experimental by
their nature and could result in the loss of the full amount supplied, and that Digital Assets are
neither deposits of or guaranteed by any bank nor insured by the FDIC or by any other government
agency. Transactions entered into in connection with Ethereum, Aztec, or other blockchains are
irreversible and final. You acknowledge and agree that you will access and use the Services at your
own risk. The risk of loss in transacting in Digital Assets can be substantial.

You further represent that:

- your access to the Services is not (1) prohibited by and does not otherwise violate or assist you
  to violate any domestic or foreign law, rule, statute, regulation, by-law, order, protocol, code,
  decree, or another directive, requirement, or guideline, published or in force that applies to or
  is otherwise intended to govern or regulate any person, property, transaction, activity, event or
  other matter, including any rule, order, judgment, directive or other requirement or guideline
  issued by any domestic or foreign federal, provincial or state, municipal, local or other
  governmental, regulatory, judicial or administrative authority having jurisdiction over us, you,
  the Services, or as otherwise duly enacted, enforceable by law, the common law or equity
  (collectively, "Applicable Laws"); or (2) contribute to or facilitate any illegal activity. You
  represent and warrant that you will comply with all Applicable Laws, and you will not use the
  Services if the laws of your country, or any Applicable Law, prohibit you from doing so; and
- you and for the duration of the time that you use the Services, (a) will not be the subject of
  economic or trade sanctions administered or enforced by any governmental authority or otherwise
  designated on any list of prohibited or restricted parties; (b) will not be in contravention of
  any laws and regulations pertaining to anti-money laundering or terrorist financing; (c) will not
  be included on the List of Specially Designated Nationals and Blocked Persons maintained by the
  U.S. Treasury Department’s Office of Foreign Assets Control (“OFAC”), any other U.S. Government
  list of prohibited or restricted parties, or on any sanctions list of the United Kingdom Foreign,
  Commonwealth & Development Office (“FCDO”) and/or pursuant to the European Union (“EU”)
  regulations; (d) will not be located, ordinarily resident, organized, established, operationally
  based, or domiciled in the United Kingdom or the State of New York (USA); (e) will not be located,
  ordinarily resident, organized, established, operationally based, or domiciled in Cuba, Iran,
  North Korea, the Crimea, Donetsk and Luhansk Regions of Ukraine, any country that is subject to a
  U.S. Government embargo or that has been designated by the U.S. Government as a “terrorist
  supporting” country, or any other country or territory in which sanctions imposed by the United
  Nations (whether through Security Council or otherwise), OFAC, the EU or FCDO apply, or otherwise
  pursuant to sanctions imposed by the U.N., OFAC, FCDO, or the EU; and (f) will not be engaged in
  the business of offering illegal or controlled products or services including, without limitation,
  firearms, explosives, dangerous materials, drugs, pornography, illegal gambling, human
  trafficking, wildlife trade, products and services derived from endangered or threatened species
  or other activities which may be considered illegal, dangerous or harmful; and (g) shall not and
  will not allow restricted persons to use a virtual private network (e.g., a VPN) or other means to
  inappropriately/evasively access any of the Services. If you do not meet the aforementioned
  requirements, you must immediately cease accessing or using the Services.

## 8. Fees

The zk.money protocol funds its sponsorship of your network transaction fees through a small
deduction taken automatically as part of transaction flows (the “FPC Funding Fee”). The FPC Funding
Fee may be deducted by the underlying smart contracts as part of the transaction itself; it is not
billed to you separately. Depending upon your transaction path, FPC Funding Fees may be deducted
from transfer amounts through self-service and relayer-swept transactions. Certain transactions may
be eligible for network fee sponsorships through fee juice balances. Deposits and withdrawals also
pay tips to the relayers and provers that complete them on Ethereum. Changes to any fee structure
should be expected over time. Cross-chain transfers may also incur bridge fees retained by a Bridge
Provider or its relayers, swap costs and execution tips, which are deducted from the amount
transferred and shown as estimates before you confirm.

## 9. Access and Use; Prohibited Conduct

To access the Services, you may be asked to provide certain registration or other information. It is
a condition of your use of the Services that all of the information you provide in connection with
the Services is correct, current, and complete. You also agree to pay us any applicable fees we may
charge in connection with your use of the Services. If you choose or are provided with a username,
password, or any other information as part of our security procedures, you must treat such
information as confidential, and you must not disclose it to any other person or entity. Your
account is provided through blockchain-based smart contracts and is not controlled by us. You also
acknowledge that your account is personal to you and agree not to provide any other person with
access to the Services or portions of it using your username, password, or other security
information. You agree to notify us immediately of any unauthorized access to or use of your
username, password, or any other breach of security. We may suspend or terminate your account and
your ability to use the Services or portions thereof for failure to comply with the Terms.

When registering for the Services, you may be asked to select a user registration handle. User
registration handles are not guaranteed and are not owned by you. Obsidion Labs reserves the right
to revoke, suspend, or terminate any user handle. Registering a handle may require a one-time
registration fee, taken from the deposit that claims it. Any paid subscription or in-app purchase
acquired (to the extent applicable) through the Apple App Store or Google Play Store is billed and
processed by Apple or Google, respectively, and is subject to the applicable app store’s payment,
auto-renewal, cancellation, and refund terms. Subscriptions purchased through an app store will
automatically renew unless canceled through your Apple App Store or Google Play account settings
prior to the end of the then-current billing period. Obsidion Labs cannot process refunds for
purchases made through the Apple App Store or Google Play Store; any refund requests must be
submitted directly to Apple or Google.

You acknowledge and agree that any data provided to you through the Services is for your internal
use only, and may not be directly resold or sublicensed to third parties.

You agree to access, use or otherwise interact with the Services only in an authorized, proper and
appropriate manner and in accordance with these Terms and with all Applicable Laws. You agree, in
connection with the Services, not to:

- violate the Terms;
- violate any Applicable Laws or regulations through your access to or use of the Services;
- share any information with us or through the Services in violation of any law;
- exploit the Services for any unauthorized purpose, or use them in a malicious way that is either
  illegal or causes negative impact to the network;
- harvest or otherwise collect information from the Services for any unauthorized purpose;
- use the Services in any manner that could disable, damage or impair them or otherwise interfere
  with them in any way;
- sublicense, sell, or otherwise distribute the Services, or any portion thereof; use any data
  mining tools, robots, crawlers, or similar data gathering and extraction tools to scrape or
  otherwise remove data from the Services;
- use any manual process to monitor or copy any of the material on the Site or that is included in
  the Services or for any unauthorized purpose without our prior written consent;
- interfere with or compromise the integrity, security, or proper functioning of any computer,
  server, network, personal device, or other information technology system, including, but not
  limited to, the deployment of viruses, trojan horses, worms, logic bombs, or other material which
  is malicious or technologically harmful to the Services, attempt to gain unauthorized access to,
  interfere with, damage, or disrupt any parts of the Services; or attack the Services via a
  denial-of-service attack or a distributed denial-of-service attack or otherwise attempt to
  interfere with the proper working of the Services;
- seek to circumvent a usage or capacity limit of any of the Services;
- defraud any person or entity, including but not limited to providing any false, inaccurate, or
  misleading information in order to unlawfully obtain the property of another;
- copy, modify, or create derivative works based on the Services;
- submit or share information that contains misrepresentations, inaccuracies, false statements, or
  defamatory, offensive, obscene, racist, indecent, abusive, harassing, violent, or otherwise
  objectionable content;
- violate any Applicable Law, rule, or regulation concerning the trading of securities, derivatives,
  or commodities or violate any applicable sanctions or trade embargo laws;
- violate any other Applicable Law, contract, intellectual property right or other third-party right
  or commit a tort; or
- attempt to reverse engineer, disassemble, decompile, decode, adapt, or otherwise attempt to derive
  or gain access to any component of the Services, in whole or in part.

In the event that you use the Services in a prohibited manner or for any other reason we determine,
in our sole discretion, we may investigate or take any other action we deem necessary, including but
not limited to taking action to terminate your ability to use or access the Services or bringing
legal action against you if your use or access of the Services results in harm or damage to us, to
rectify the prohibited conduct or any consequences resulting therefrom and we may consult and
cooperate with law enforcement authorities where and when we deem appropriate or necessary, in our
sole discretion.

## 10. Termination

We may, at any time and at our sole discretion, suspend, terminate, deactivate, and delete your
access to all or any part of the Services with or without notice to you for any reason or for no
reason at all, including without limitation if: (i) you breach any provision of these Terms; or (ii)
you infringe any intellectual property rights of Obsidion Labs or any third party. We reserve the
right to take necessary legal action in connection with suspected illegal or unauthorized use of the
Services, including but not limited to obtaining a court order, reporting such activity to law
enforcement or other applicable regulatory authority. You may stop using the Services and uninstall
the Application at any time. Where the Application provides an option to delete your account or
off-chain data (or where you submit a deletion request as described in our Privacy Policy), we will
delete off-chain information associated with your use of the Application in accordance with our
Privacy Policy and Applicable Law; however, you acknowledge that because zk.money operates on
public, immutable blockchain infrastructure, on-chain smart contract data and transaction records
cannot be modified or deleted by Obsidion Labs.

## 11. Third-Party Information or Services

The Services may be integrated with or otherwise give access to applications, services, websites,
tools, technology, data, operations, features or resources that are provided or otherwise made
available by third parties (“Third-Party Services”), including without limitation, mobile
application distribution platforms (such as the Apple App Store and Google Play Store), mobile
operating system providers (such as Apple Inc. and Google LLC and/or any of their relevant
affiliates), push notification services, wireless carriers, authentication services (e.g.,
Passkeys), Ethereum network, the Aztec network, stablecoin issuers, Github, Domain registrar and
DNS, AWS (including AWS Nitro), Ethereum Name Service, Across Protocol and any other Bridge
Provider, Uniswap, Curve, any Savings Network Vaults, Predicate and TRM Labs.

If the Services contain links to such Third-Party Services, they are provided for your convenience
only. We have no control over the content of those sites or resources, and accept no responsibility
for them or for any loss or damage that may arise from your use of them. If you decide to access
Third-Party Services integrated with or linked to the Site or any Services, you do so entirely at
your own risk and subject to the terms and conditions of use, privacy policies, or other agreements
with those third parties that are applicable to those Third-Party Services, which we do not control
and otherwise may have no relationship with. Please review any applicable terms, policies or
agreements of Third-Party Services prior to engaging with them. We reserve the right to withdraw
linking permission without notice. We have no control over and are not responsible for such
Third-Party Services, including the accuracy, availability, reliability, verification or
completeness of information or content shared by or available through Third Party Services, or the
privacy practices of such services. Your use of Third-Party Services is directly between you and
that third party, and you acknowledge and agree that we are not responsible or liable, directly or
indirectly, for any damage or loss caused or alleged to be caused by or in connection with your use
of or reliance on any Third-Party Services.

## 12. Accessing the Application

- **Third-Party Application Access.** With respect to any Application accessed through or downloaded
  from the Apple App Store (an “App Store Sourced Application”), you shall only use the App Store
  Sourced Application (i) on an Apple-branded product that you own or control and that runs iOS (or
  any other applicable Apple proprietary operating system) and (ii) as permitted by the “Usage
  Rules” set forth in the Apple Media Services Terms and Conditions, except that such App Store
  Sourced Application may be accessed, acquired, and used by other accounts associated with the
  purchaser via Apple's Family Sharing function, volume purchasing, or Legacy Contacts function.
  Notwithstanding the first sentence in this Section, with respect to any Application accessed
  through or downloaded from the Google Play Store (a “Google Play Sourced Application”), you may
  have additional license rights with respect to use of the Google Play Sourced Application on a
  shared basis within your designated family group in accordance with the Google Play Terms of
  Service.
- **Accessing and Downloading the Application from the Apple App Store.** The following applies to
  any App Store Sourced Application accessed through or downloaded from the Apple App Store:
  - You acknowledge and agree that (1) these Terms are concluded between you and Obsidion Labs only,
    and not Apple, and (2) Obsidion Labs, not Apple, is solely responsible for the App Store Sourced
    Application and content thereof. Your use of the App Store Sourced Application must comply with
    the Apple Media Services Terms and Conditions.
  - You and Obsidion Labs acknowledge that, as between Obsidion Labs and Apple, Obsidion Labs is
    solely responsible for providing any maintenance and support services with respect to the App
    Store Sourced Application to the extent specified in these Terms, if applicable, or as required
    under Applicable Law or the terms of any App Store Sourced Application. You further acknowledge
    that Apple has no obligation whatsoever to furnish any maintenance and support services with
    respect to the App Store Sourced Application.
  - As between Obsidion Labs and Apple, Obsidion Labs is solely responsible for any product
    warranties, whether express or implied by law, to the extent not effectively disclaimed in these
    Terms. In the event of any failure of the App Store Sourced Application to conform to any
    applicable warranty, you may notify Apple, and Apple will refund the purchase price (if any) for
    the App Store Sourced Application to you, and to the maximum extent permitted by Applicable Law,
    Apple will have no other warranty obligation whatsoever with respect to the App Store Sourced
    Application. As between Obsidion Labs and Apple, any other claims, losses, liabilities, damages,
    costs, or expenses attributable to any failure to conform to any warranty will be the sole
    responsibility of Obsidion Labs.
  - You and Obsidion Labs acknowledge that, as between Obsidion Labs and Apple, Apple is not
    responsible for addressing any claims you have or of any third party relating to the App Store
    Sourced Application or your possession and use of the App Store Sourced Application, including,
    but not limited to: (1) product liability claims; (2) any claim that the App Store Sourced
    Application fails to conform to any applicable legal or regulatory requirement; and (3) claims
    arising under consumer protection, privacy or similar legislation.
  - You and Obsidion Labs acknowledge that, in the event of any third-party claim that the App Store
    Sourced Application or your possession and use of that App Store Sourced Application infringes
    that third party's intellectual property rights, as between Obsidion Labs and Apple, Obsidion
    Labs, not Apple, will be solely responsible for the investigation, defense, settlement and
    discharge of any such intellectual property infringement claim to the extent required by these
    Terms.
  - You and Obsidion Labs acknowledge and agree that Apple, and Apple's subsidiaries, are
    third-party beneficiaries of these Terms as related to your license of the App Store Sourced
    Application, and that, upon your acceptance of these Terms, Apple will have the right (and will
    be deemed to have accepted the right) to enforce these Terms as related to your license of the
    App Store Sourced Application against you as a third-party beneficiary thereof.
  - Without limiting any other terms of these Terms, you must comply with all applicable third-party
    terms of agreement (including your wireless data service agreement) when using the App Store
    Sourced Application.
  - Without limiting any other terms of these Terms, you represent and warrant that (1) you are not
    located in a country that is subject to a U.S. Government embargo, or that has been designated
    by the U.S. Government as a “terrorist supporting” country; and (2) you are not listed on any
    U.S. Government list of prohibited or restricted parties.
  - Any end-user questions, complaints, or claims with respect to the App Store Sourced Application
    should be directed to Obsidion Labs Limited at Second Floor, O’Neal Building, 78 Main Street,
    Road Town, Tortola, British Virgin Islands, or company@obsidion.xyz.
- **Accessing and Downloading the Application from the Google Play Store.** The following applies to
  any Google Play Sourced Application accessed through or downloaded from the Google Play Store: (i)
  your download and use of the Google Play Sourced Application must comply with the Google Play
  Terms of Service, and in the event of any conflict between these Terms and the Google Play Terms
  of Service regarding your download or family-group sharing rights for the Google Play Sourced
  Application, the Google Play Terms of Service will control solely to the extent of that conflict;
  and (ii) you acknowledge that these Terms are between you and Obsidion Labs only, and not Google
  LLC or its affiliates (“Google”), and that Google has no responsibility or liability for the
  Google Play Sourced Application, its content, or any maintenance, support, warranty, or refund
  obligations (except as expressly provided in the Google Play Terms of Service).
- **Application Updates.** From time to time, Obsidion Labs may develop and provide updates, bug
  fixes, patches, or new versions of an Application, which may modify or delete certain features or
  functionality. Depending on your device and app store settings, updates may download and install
  automatically or require you to manually install them. You acknowledge that an Application (or
  portions thereof) may not properly operate if you fail to install available updates or maintain a
  compatible operating system, and that all updates are governed by these Terms.

## 13. Feedback

You may voluntarily post, submit or otherwise communicate to us through any means, including through
the Site and third-party channels (e.g., Discord), with questions, comments, suggestions, ideas,
original or creative materials or other information in connection with the Services (collectively,
“Feedback”). By posting or submitting any Feedback to us, you hereby irrevocably grant to Obsidion
Labs a worldwide, perpetual, irrevocable, royalty-free, and fully sublicensable license to use,
reproduce, modify, adapt, publish, translate, create derivative works from, distribute, perform and
display such Feedback (in whole or in part) in any media and to incorporate the Feedback into other
works in any format or medium now known or later developed. You understand that Obsidion Labs may
treat Feedback as nonconfidential.

## 14. Reliance on Information

You acknowledge and agree that all information displayed, presented on, or provided through the
Services is for informational and educational purposes only and should not be construed as legal,
financial, investment, or tax advice. We do not warrant the accuracy or completeness of such
information. The availability of certain Digital Assets through the Services does not constitute an
endorsement or solicitation or a recommendation to purchase such Digital Asset(s). We are a software
provider and do not endorse any Digital Assets that are displayed or otherwise made available
through the Services. Any fee figure presented before confirmation is an estimate and may vary from
the amount actually paid.

## 15. Disclaimers and No Warranties

We make no representation or warranties about the completeness, quality, functionality, accuracy,
reliability, security or availability of the Services. We reserve the right to modify, suspend, or
discontinue any feature or functionality of the Services at any time with or without notice to you,
and we shall not be liable to you or to any third party should we exercise such rights. The
technologies on which the Services rely may be subject to sudden changes and we cannot and do not
guarantee that your access to or use of the Services will be uninterrupted or error free. You assume
all risks related thereto. We make no claims that the Services or any of its content is accessible
or appropriate in your country.

We do not have any maintenance, update, or support obligations with respect to any of the Services.
You agree that our updates to any of the Services may change the requirements necessary to use such
Services, and you agree that in such an event you are responsible for any necessary actions,
including but not limited to updating software or hardware to access and use such Services. To the
fullest extent provided by law, we will not be liable for any loss or damage caused by a distributed
denial-of-service attack, viruses, or other technologically harmful material that may infect your,
or any end user’s, mobile devices, computer equipment, computer programs, data, or other proprietary
material due to your use of the Services or information obtained through the Services or to your
downloading of any Application or any material posted on it, or on any website linked to it. YOU
ACCEPT THE INHERENT SECURITY RISKS OF PROVIDING INFORMATION AND DEALING ONLINE OVER THE INTERNET,
YOU AGREE THAT WE HAVE NO LIABILITY OR RESPONSIBILITY FOR ANY BREACH OF SECURITY.

YOU EXPRESSLY UNDERSTAND AND AGREE THAT YOUR ACCESS TO AND USE OF ANY OF THE SERVICES IS AT YOUR
SOLE RISK, AND THAT ACCESS TO ANY OF THE SERVICES IS PROVIDED ON AN “AS IS” AND “AS AVAILABLE”
BASIS. TO THE FULLEST EXTENT PERMISSIBLE PURSUANT TO APPLICABLE LAW, WE HEREBY DISCLAIM ALL
WARRANTIES OF ANY KIND EITHER EXPRESS OR IMPLIED, STATUTORY, OR OTHERWISE, INCLUDING BUT NOT LIMITED
TO ANY WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE, TITLE, NON-INFRINGEMENT AND
ALL WARRANTIES ARISING FROM COURSE OF DEALING, USAGE, OR TRADE PRACTICE. WITHOUT LIMITING THE
FOREGOING, NEITHER OBSIDION LABS NOR ANYONE ASSOCIATED WITH OBSIDION LABS REPRESENTS OR WARRANTS
THAT THE SERVICES OR INFORMATION OBTAINED THROUGH THE SERVICES WILL BE ACCURATE, RELIABLE,
ERROR-FREE, FREE OF HARMFUL COMPONENTS, OR UNINTERRUPTED, THAT DEFECTS WILL BE CORRECTED, THAT OUR
SERVICES OR THE SERVER THAT MAKES THEM AVAILABLE ARE FREE OF VIRUSES OR OTHER HARMFUL COMPONENTS, OR
THAT THE SERVICES OR INFORMATION OBTAINED THROUGH THE SERVICES WILL OTHERWISE MEET YOUR NEEDS OR
EXPECTATIONS. THE FOREGOING DOES NOT AFFECT ANY WARRANTIES THAT CANNOT BE EXCLUDED OR LIMITED UNDER
APPLICABLE LAW.

All third-party materials are provided “AS IS” and any representation or warranty of or concerning
any third-party materials is strictly between you and the third-party owner or distributor of such
third-party materials.

WE DO NOT HAVE ANY CONTROL, MANAGEMENT OR ADMINISTRATIVE CAPABILITIES OVER AZTEC, ETHEREUM, OR ANY
OTHER BLOCKCHAIN AND ARE NOT RESPONSIBLE FOR YOUR TRANSACTIONS THEREON. FOR THE AVOIDANCE OF DOUBT,
ETHEREUM, AND AZTEC AND ANY BRIDGE PROVIDER ARE NOT PART OF THE SITE, ANY APPLICATION OR THE
SERVICES MADE AVAILABLE BY US UNDER THESE TERMS OR OTHERWISE. WE EXPRESSLY DISCLAIM ANY LIABILITY
FOR LOSSES OR DAMAGES ARISING FROM OR RELATING TO YOUR INTERACTION WITH, OR ACTIONS TAKEN ON,
ETHEREUM, AZTEC, OR ANY OTHER BLOCKCHAIN NETWORK, WALLET, OR OTHER ELECTRONIC WALLET, THROUGH THE
SERVICES OR OTHERWISE, INCLUDING BUT NOT LIMITED TO ANY LOSSES, DAMAGES OR CLAIMS ARISING FROM: LOST
PASSKEYS, LOST PASSWORDS, LOST, STOLEN, OR COMPROMISED MOBILE DEVICES, MOBILE OPERATING SYSTEM
UPDATES OR INCOMPATIBILITIES, APP STORE OR GOOGLE PLAY STORE OUTAGES, RESTRICTIONS, OR REMOVALS,
MALFUNCTION, NETWORK CONGESTION, NETWORK FAILURE, CONSENSUS FAILURES, SERVER FAILURE, EXPLOITS,
FORKS, NODE ISSUES, CHAIN REORGANIZATIONS, FEE SETTINGS, USER ERROR, INCORRECT RECIPIENT DATA,
INCORRECT TRANSACTION DATA, VALIDATOR BEHAVIOR, EXECUTION SPEED, LANDING TIME, TRANSACTION ORDERING,
MAXIMAL EXTRACTABLE VALUE OUTCOMES, CROSS-CHAIN BRIDGE DELAYS, FAILURES OR REFUNDS, THIRD-PARTY
SMART CONTRACT BEHAVIOR, SOFTWARE BUGS, ERRORS, SIMULATION INACCURACIES, DOWNTIME, TECHNICAL FAULTS
IN THE BLOCK BUILDING OR SUBMISSION PROCESS, OR DATA LOSS.

## 16. Indemnification

To the fullest extent permitted by Applicable Law, you agree to indemnify, defend and hold harmless
Obsidion Labs and our licensors, and each of our and their respective employees, officers,
directors, agents and representatives (individually and collectively, the “Obsidion Labs Parties”)
from and against all liability for monetary damages, contractual claims of any nature, economic loss
(including direct, incidental or consequential damages), loss of income or profits, fines,
penalties, exemplary or punitive damages, and any other injury, damage, or harm, including
reasonable attorney's fees (collectively, "Damages") that relate in any way to any demand, claim,
regulatory action, proceeding or lawsuit, regardless of the cause or alleged cause, whether the
allegations are groundless, fraudulent, false or lack merit and regardless of the theory of recovery
("Claims" and each, a "Claim") arising out of or relating to: (i) your access to or use of the
Services; (ii) violation or breach of the Terms or violation of Applicable Law by you, your
customers, users, employees, agents and other associated persons; (iii) a dispute between you and
any third party; (iv) your alleged or actual infringement or misappropriation of any third party's
intellectual property or other rights; and (v) your Feedback. In the event we receive a third party
subpoena or other compulsory legal order or process associated with Claims described in (i) through
(v) above, then, in addition to the indemnification set forth above, you will reimburse us for the
time, effort and expenditures we expended responding to such matters at our then-current hourly
rates as well as our reasonable attorneys' fees.

If you are obligated to indemnify us, then you agree that we will have the right in our sole
discretion, to control any action or proceeding and to determine whether we wish to settle and if
so, on what terms, and you agree to fully cooperate with us in the defense or settlement of such
Claim.

## 17. Limitation of Liability

TO THE FULLEST EXTENT PERMITTED BY APPLICABLE LAW, IN NO EVENT WILL OBSIDION LABS AND THE OTHER
OBSIDION LABS PARTIES BE LIABLE FOR DAMAGES OF ANY KIND, UNDER ANY LEGAL THEORY, ARISING OUT OF OR
IN CONNECTION WITH YOUR USE OF OR INABILITY TO USE THE SERVICES, ANY WEBSITE LINKED TO THEM, ANY
CONTENT MADE AVAILABLE IN CONNECTION WITH THE SERVICES, INCLUDING ANY DIRECT, INDIRECT, SPECIAL,
INCIDENTAL, CONSEQUENTIAL OR PUNITIVE DAMAGES, INCLUDING BUT NOT LIMITED TO, EMOTIONAL DISTRESS,
LOSS OF REVENUE, LOSS OF PROFITS, LOSS OF BUSINESS OR ANTICIPATED SAVINGS, LOSS OF USE, LOSS OF
GOODWILL, LOSS OF DATA, AND LOSS OF OTHER ASSETS, WHETHER CAUSED BY TORT (INCLUDING NEGLIGENCE),
BREACH OF CONTRACT, OR OTHERWISE, EVEN IF FORESEEABLE. TO THE FULLEST EXTENT PROVIDED BY LAW, IN NO
EVENT WILL THE COLLECTIVE LIABILITY OF OBSIDION LABS AND THE OTHER OBSIDION LABS PARTIES, TO ANY
PARTY (REGARDLESS OF THE FORM OF ACTION, WHETHER IN CONTRACT, TORT, OR OTHERWISE) EXCEED THE GREATER
OF ONE HUNDRED U.S. DOLLARS (US $100.00) OR THE TOTAL AMOUNT YOU PAID OBSIDION LABS TO USE THE
SERVICES IN THE TWELVE (12) MONTHS PRIOR TO THE DATE OF AN INITIAL CLAIM MADE AGAINST US. THE
FOREGOING DOES NOT AFFECT ANY LIABILITY THAT CANNOT BE EXCLUDED OR LIMITED UNDER APPLICABLE LAW.

## 18. Release

To the fullest extent permitted by Applicable Law, you hereby release Obsidion Labs and the other
Obsidion Labs Parties from, and hereby waive and relinquish, each and every past, present, and
future dispute, responsibility, liability, claim, controversy, demand, right, action or cause of
action of every kind and nature and/or damages (actual and consequential) of every kind and nature,
known and unknown (including claims of negligence), that arises directly or indirectly from, the
Services (including any user content, interactions with, or act or omission of, other users of the
Services or any third-party websites, links, ads, and advice or feature alerts provided). IF YOU ARE
A CALIFORNIA RESIDENT, YOU HEREBY WAIVE YOUR RIGHTS UNDER CALIFORNIA CIVIL CODE § 1542, WHICH
PROVIDES: “A GENERAL RELEASE DOES NOT EXTEND TO CLAIMS WHICH THE CREDITOR DOES NOT KNOW OR SUSPECT
TO EXIST IN HIS OR HER FAVOR AT THE TIME OF EXECUTING THE RELEASE, WHICH IF KNOWN BY HIM OR HER MUST
HAVE MATERIALLY AFFECTED HIS OR HER SETTLEMENT WITH THE DEBTOR.”

## 19. Dispute Resolution and Binding Arbitration

PLEASE READ THE FOLLOWING SECTION CAREFULLY BECAUSE IT REQUIRES YOU TO ARBITRATE CERTAIN DISPUTES
AND CLAIMS WITH OBSIDION LABS AND LIMITS THE MANNER IN WHICH YOU CAN SEEK RELIEF FROM US. NO CLASS
OR REPRESENTATIVE ACTIONS OR ARBITRATIONS ARE ALLOWED UNDER THIS ARBITRATION PROVISION. IN ADDITION,
ARBITRATION PRECLUDES YOU FROM SUING IN COURT OR HAVING A JURY TRIAL.

**No Representative Actions.** You agree that any dispute arising out of or related to these Terms
or any of the Services is personal to you and Obsidion Labs and that any dispute will be resolved
solely through individual action, and will not be brought as a class arbitration, class action or
any other type of representative proceeding.

**Arbitration of Disputes.** Except for claims or disputes in which you or Obsidion Labs seeks
injunctive or other equitable relief for the alleged infringement or misappropriation of
intellectual property, you and Obsidion Labs waive your rights to a jury trial and to have any other
claim or dispute arising out of or related to these Terms (collectively, “Disputes”) resolved in
court. Instead, for any Dispute that you have against Obsidion Labs you agree to first contact
Obsidion Labs and attempt to resolve the claim informally by sending a written notice of your claim
(“Notice”) to Obsidion Labs by email at company@obsidion.xyz. The Notice must (a) include your name,
residence address, email address, and telephone number; (b) describe the nature and basis of the
Dispute; and (c) set forth the specific relief sought. If you and Obsidion Labs cannot reach an
agreement to resolve the Dispute within thirty (30) days after such Notice is received, then either
party may submit the Dispute to confidential, binding arbitration. The arbitration shall be
administered in the British Virgin Islands by the BVI International Arbitration Centre under the BVI
IAC Arbitration Rules and conducted by a single arbitrator. The arbitrator may conduct only an
individual arbitration and may not consolidate more than one individual’s claims, preside over any
type of class or representative proceeding or preside over any proceeding involving more than one
individual. The arbitration will allow for the discovery or exchange of non-privileged information
relevant to the Dispute. The arbitrator, Obsidion Labs, and you will maintain the confidentiality of
any arbitration proceedings, judgments and awards, including information gathered, prepared and
presented for purposes of the arbitration or related to the Dispute(s) therein. The arbitrator will
have the authority to make appropriate rulings to safeguard confidentiality, unless the law provides
to the contrary.

Any dispute must be filed within one year after the relevant claim arose; otherwise, the Dispute is
permanently barred, which means that you and Obsidion Labs will not have the right to assert the
claim.

**Opt-Out.** You have the right to opt-out and not be bound by the arbitration provisions set forth
in this Section 19 by sending written notice of your decision to opt-out to company@obsidion.xyz.
The notice must be sent to Obsidion Labs within thirty (30) days of your first registering to use
the Services or agreeing to these Terms, whichever comes first; otherwise, you shall be bound to
arbitrate disputes on a non-class basis in accordance with these Terms. If you opt-out of only the
arbitration provisions, and not also the class action waiver, the class action waiver still applies.
You may not opt-out of only the class action waiver and not also the arbitration provisions. If you
opt-out of these arbitration provisions, Obsidion Labs will also not be bound by them.

If any portion of this Section 19 is found to be unenforceable or unlawful for any reason, (a) the
unenforceable or unlawful provision shall be severed from these Terms; (b) severance of the
unenforceable or unlawful provision shall have no impact whatsoever on the remainder of this Section
19 or the parties’ ability to compel arbitration of any remaining claims on an individual basis
pursuant to this Section 19; and (c) to the extent that any claims must therefore proceed on a
class, collective, consolidated, or representative basis, such claims must be litigated in a civil
court of competent jurisdiction and not in arbitration, and the parties agree that litigation of
those claims shall be stayed pending the outcome of any individual claims in arbitration. Further,
if any part of this Section 19 is found to prohibit an individual claim seeking public injunctive
relief, that provision will have no effect to the extent such relief is allowed to be sought out of
arbitration, and the remainder of this Section 19 will be enforceable.

## 20. Governing Law and Venue

Any dispute arising from these Terms will be governed by and construed and enforced in accordance
with the laws of the British Virgin Islands without regard to conflict of law rules or principles
that would cause the application of the laws of any other jurisdiction. Any dispute between the
parties that is not subject to arbitration will be resolved in the courts of the British Virgin
Islands.

## 21. Severability

If any provision or part of a provision of these Terms is unlawful, void or unenforceable, that
provision or part of the provision is deemed severable from these Terms and does not affect the
validity and enforceability of any remaining provisions.

## 22. Force Majeure

You acknowledge and agree that we will not be liable for failures or delays in providing Services or
other non-performance caused by events including but not limited to strikes, insurrection, riot,
civil unrest, war, fires, utility, or power failures, equipment failures, changes in law,
cyberattacks, denial of service attacks, non-performance of our vendors or suppliers, acts of God,
pandemic or epidemic events, or other causes over which we have no reasonable control. We will make
reasonable efforts to limit the effect of any of those events and start or restart the Services as
soon as those events have been fixed.

## 23. Miscellaneous

The failure of Obsidion Labs to exercise or enforce any right or provision of these Terms will not
operate as a waiver of such right or provision. All waivers must be in writing to be effective.
These Terms reflect the entire agreement between the parties relating to the subject matter hereof
and supersede all prior agreements, representations, statements and understandings of the parties.
The section titles in these Terms are for convenience only and have no legal or contractual effect.
Use of the word “including” will be interpreted to mean “including without limitation.” Except as
otherwise provided herein (including in Section 12 with respect to Apple and its subsidiaries),
these Terms are intended solely for the benefit of the parties and are not intended to confer
third-party beneficiary rights upon any other person or entity. If any provision of these Terms is
found to be invalid, illegal, or unenforceable, such provision shall be modified so that it is valid
and enforceable to the maximum extent permitted by law and the remaining provisions of the Terms
will continue in full force and effect. Your relationship to Obsidion Labs is that of an independent
contractor. Nothing in these Terms shall be construed to create any association, partnership, joint
venture, employment, agency relationship, or any other fiduciary relationship between you and
Obsidion Labs for any purpose. These Terms, and your rights and obligations herein, may not be
assigned, subcontracted, delegated, or otherwise transferred by you without Obsidion Labs’s prior
written consent, and any attempted assignment, subcontract, delegation, or transfer in violation of
the foregoing will be null and void. Obsidion Labs may freely assign these Terms. Any notices or
other communications provided by us under these Terms will be given: (i) via email; or (ii) by
posting to the Services. For notices made by email, the date of receipt will be deemed the date on
which such notice is transmitted. You agree that communications and transactions between us may be
conducted electronically. Any provisions of these Terms that by their nature should survive
termination (including, without limitation, provisions regarding intellectual property,
indemnification, disclaimers, limitation of liability, release, dispute resolution, and feedback)
will survive termination.

## 24. Contacting Us

Please contact Obsidion Labs Limited at [company@obsidion.xyz](mailto:company@obsidion.xyz) or by
mail at Obsidion Labs Limited at Second Floor, O’Neal Building, 78 Main Street, Road Town, Tortola,
British Virgin Islands, with any questions, complaints, or claims about these Terms, the Services,
or any Application.

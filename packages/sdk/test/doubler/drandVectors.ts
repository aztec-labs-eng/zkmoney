// Copied from packages/contracts/doubler/contracts/doubler_contract/src/test/vectors.nr, which
// ref/contract_vectors.py generates from live drand evmnet rounds.

import type { SettleWitness } from "../../src/services/doubler/types.js"

export const BEACONS: [SettleWitness, SettleWitness, ...SettleWitness[]] = [
  {
    round: 1000n,
    sigX: [0x857d0a9559ddd216ca31a286f6a8ccn, 0x5996329504d3a56b482d9222bf7205n, 0x6fdn],
    sigY: [0x32c76dea88a777b39bcf3cac5fdbd6n, 0xf021aac2f13553fb164f62bc3a5can, 0xa12n],
    c: [
      [
        [0x99b54bb6bb929d218e216bc593b072n, 0xdf31dcbd2e8380efbd2ad12e45ac17n, 0xe63n],
        [0xaa5681bc964fab60c5c998bb70f56n, 0xe775b392e4f48b27032d6f4905e5d9n, 0x2394n],
      ],
      [
        [0xea0158af515d3dea50863310c818f7n, 0x6e2f97634d852eaefbf3633bd521dbn, 0xda1n],
        [0x55a80af750f50cd37ac96a7d15e4e3n, 0xc43ad306b8f4421ce5d1e037085e6n, 0xb69n],
      ],
      [
        [0xe255b99c5dc7efc37e1f372b8ff8f2n, 0xe1a5366b68c8770210e62d8f3e8a26n, 0x4d0n],
        [0x2fce026a1d542c35e229d674e89a9en, 0xb886fa12a92792b1e2d8a425464e47n, 0x235en],
      ],
      [
        [0x57a12dd625ce1d2ae42b89883f13b7n, 0x8c6fd574be53cfc35460dd29609e35n, 0x2fc1n],
        [0xfd52aa091b1e466d1a896976d95550n, 0xfebf5cdd6ce3505e981d2826df0e25n, 0x186cn],
      ],
      [
        [0xac4c980dec25a3e6c63b7a97b86e59n, 0x52d4cacceb5ad1903f87ac35eca46cn, 0xeban],
        [0xd05ff4304f2ac0ee71dfe5b5302fc8n, 0x3a7d50b5e93ba8e529215769109e64n, 0x1d3n],
      ],
      [
        [0x30dfa872f992c98b77cbe737025351n, 0xd8a8dcabf82a5ba41decea6ac2b011n, 0x2db0n],
        [0x5d143704849a1c7667864ff333eb06n, 0x9ee02da1aea01af778a0802dc4ba30n, 0x1174n],
      ],
    ],
    cInv: [
      [
        [0x2bb91ab0de8b07846247fbf2d640ean, 0x5a624c9a72ab515d4404c2d7014dd5n, 0x588n],
        [0x3de4f0d1b515a31758fab1743da177n, 0x5940f7bbe3737a0e589af2090341aan, 0xa04n],
      ],
      [
        [0xd32a3e9e7382c808b247a731177393n, 0x374db66d2fa8264825ed6f37c8aed6n, 0x1e27n],
        [0xaaa822fe9f1be0b83f039c4bb71n, 0xe02c87635ac8cb29cb591ac4697988n, 0x14ffn],
      ],
      [
        [0xe5193994f33b15d4b0a271e9bf4bcen, 0xf11db5887e1881b3efc1e4016060a0n, 0x198n],
        [0x22533e3ccb1f258200b10e916cb275n, 0xac7c9cf6ada5686d5b06a277c23fdfn, 0xb64n],
      ],
      [
        [0x1f120c3d2c755a23f527a4a078be0an, 0x684e18dbc399abfa50409ce580ab20n, 0x87bn],
        [0xe857f3fe9b1e9cd9c204db242d6ac2n, 0x824c4c766e7bda7ea36f336e907bbbn, 0x1169n],
      ],
      [
        [0x696f109a9b13dbc281bec9a800108cn, 0xf98536cc380a2e502ba7865dddace2n, 0x23d9n],
        [0x6de31b2988bc427428e19c273e0b33n, 0xceeb0e57fa4772c429ace39a1a2e5an, 0x1791n],
      ],
      [
        [0xaabb419768d35f0949e6be5793905fn, 0xd612c69f93ea8efc60fda0b081c695n, 0x230an],
        [0x8d715feaaac4017090f0438887ebdcn, 0x4cffe160b99adf365b664f344fc361n, 0x238bn],
      ],
    ],
    sIdx: 1,
  },
  {
    round: 1100n,
    sigX: [0x7b65b06c1738f7bee5e4cb9426329en, 0x43fb43764b9e6318608a0799e0f65n, 0x6d1n],
    sigY: [0x213375ccb527d78fe54b15deee443en, 0x52bd977b912efd739677051f1b9cbfn, 0x1b77n],
    c: [
      [
        [0x2c20e7ab823877a0ebc9998997539fn, 0xda26349e4698c387d9955c68978c02n, 0xcc0n],
        [0x705fbd421b3bde50cffb8d2bea9354n, 0x3b352c65945153a358fcc7fd5a3c56n, 0x25an],
      ],
      [
        [0x15de0dce9fe5382dba1eb80050c87fn, 0x7134d859ff537959e2007f0215efebn, 0x1a08n],
        [0x4e5f0e17e1762ebf2e51d5f9c9582fn, 0x1db7881100ab47863e3ece1ad4ddb6n, 0x919n],
      ],
      [
        [0x8630cf7c1b08e40ad8acea84aae65dn, 0xe23023329451b2c3ff762b1a2e2fean, 0x2492n],
        [0xd7c6794fbdd2d165547b88019b7f6cn, 0xa4df9eec23f043bf02e7eadae68b70n, 0x13b7n],
      ],
      [
        [0x1748075865d1035f1c4d43783d7fc0n, 0x98f241e9c5bb9b49e4eb0f6707048fn, 0x23c8n],
        [0xc19335d58d4208bf99026213678397n, 0x472cc0b59729f15ad133ceb3406a02n, 0xdd2n],
      ],
      [
        [0xaa317efd52147854a76a9eee46e78n, 0x547255bd4d476be54ecabdd16d8cbdn, 0x1aebn],
        [0x893f7960a78468b8db8c581736cf97n, 0x44a8b95f5bb8a1204baa15d4a89ebfn, 0xc89n],
      ],
      [
        [0x47a94763eb15c0cf7d5b3608c215a7n, 0xef0185ef5bcdfb6f4d2ca378a17c21n, 0x17acn],
        [0xe8fddf7f4861d876900cc0eccd5f74n, 0x78bdc5e9a43a77a902457681992f4dn, 0x96bn],
      ],
    ],
    cInv: [
      [
        [0xfb7c478e45b47cc1101868284becb3n, 0xbf7e8afaed8df970acff36f784746an, 0x24ffn],
        [0x814c2b201aa2cdc848f8f0c9f03f8cn, 0xaaf3bed723dcc61d48251b16586562n, 0x100dn],
      ],
      [
        [0x7b0d702a4a7ba351f999f5c233f464n, 0xf45d72272556bb90c48ceb13c9bb6n, 0x1982n],
        [0xa0a6412f649439c897b0121df65f9an, 0x2f542f6d978185f747fe60e8e8d006n, 0x140bn],
      ],
      [
        [0x793d00c643943fead9d1d25f10a422n, 0xafbfffd077548f554309ce65769ccn, 0x18a0n],
        [0x62aca7e068bd60f034210c0ce255ddn, 0x100eafb98379b509e728c17420c5ban, 0x248n],
      ],
      [
        [0x3fc7b74be3113d703a5ea55fd2c2c6n, 0x3b60de7127550c4bd69e501f962bb0n, 0x1ddan],
        [0x6a71a9b4556b75ced3128a78db43ccn, 0x17a778188de3bbbaad3c7fc5a4183en, 0x213en],
      ],
      [
        [0x8b288ec835161fef25c9c55c7cac24n, 0xb969f42a6b55a81389a46c6823f05n, 0xbadn],
        [0xecca695dc9324847b8052f5f03415n, 0x132656e81cc9c0e9889c9d23e58b32n, 0x1bbfn],
      ],
      [
        [0x9d963c827d2d03a0a071900b94ff03n, 0xc393898ba43b123bf19cee19082882n, 0x21fcn],
        [0x22ab01d733ca00d665585711a64b7cn, 0x8d644ef6e52fdefd9d6be2c17e4a4dn, 0x188cn],
      ],
    ],
    sIdx: 1,
  },
  {
    round: 1200n,
    sigX: [0x939a80a1bf81fda412c070daee03b3n, 0x73f3ca2c77cf50ccb7f0ac2690cf77n, 0x3afn],
    sigY: [0x784d71289a92b4ae845a97731f95a3n, 0xe9284ae87bcd5f0ac5957ee7fc6dffn, 0x1e79n],
    c: [
      [
        [0xd28c5729b41c559c5fa1ab51b9d2e6n, 0x7ce4d3c43ee191e24d6a86e773c0c4n, 0x2d8en],
        [0xf9ec010aafb953c08d171c2c71b014n, 0xde358da0eb54df067fe8d04b14a314n, 0x1f2en],
      ],
      [
        [0xf6c7264b655f5a11db0ab4c7f9f9b3n, 0xb268957b56dec46508b8a067d274d0n, 0x2cafn],
        [0xbfc9d88a0fa836bfc888883a1aa8f8n, 0xefd5fb6d0f82b2de438f0bc956698an, 0xc87n],
      ],
      [
        [0x50260de5a493ab9949f34f006728fan, 0xbadfbfdce82d14259e7c4c46dd0950n, 0xb99n],
        [0xf3c91d85ffe7be887b3d590b53195dn, 0xbdc87c28923d21ac5a29c5c8185220n, 0x826n],
      ],
      [
        [0xdd1865f841d3ce80ea4bd406694d29n, 0x9f47bca6285e1eaa455b2096d0967fn, 0x2232n],
        [0xf579aad44bd917bd2c1fd942c21836n, 0x7ed218896397aacc5c95ebdcf9359cn, 0x3ben],
      ],
      [
        [0xd39331c4c818cb3a301c992d94a9en, 0xdcec9d81bdd91a1fb34a5b0ffb768dn, 0xfc4n],
        [0xeea8714599cd77cb3b013b328a2fb2n, 0xf1ce8b22e0df8f40bf7b4cdc66d898n, 0x1d1fn],
      ],
      [
        [0x958a0083f265bf262a94ed7fa43052n, 0xeee587cc54898adedeea13e7844511n, 0x2799n],
        [0xe589b3d8accf4558976bbd6ea45316n, 0xa7865856f8a9f14ffe3145fa98a082n, 0x2ce3n],
      ],
    ],
    cInv: [
      [
        [0xb0d2c42a1d8dc48b59309490f7be38n, 0x71702cfdd244d56e09a9ae584aed0an, 0x2e14n],
        [0x1eaf27998168e33317a920c822dafbn, 0x70618670907b96b121819ea5879fa5n, 0x47cn],
      ],
      [
        [0xbb468a4cfa01f9655a81e8e2553657n, 0x8891afbd055fd5710234582b95f017n, 0x2c2an],
        [0x9d07421ce3911691c1539573552abcn, 0xa736c57548a02956d502c667b41803n, 0x1324n],
      ],
      [
        [0x9b543101b40a7f8c6ffa0e9b146401n, 0x78542fd59e66b5f6eb0338f62cab3fn, 0x2e9bn],
        [0xa6a16cae1667e89f2020b7bbfa30d4n, 0x46e8e041a743b22a93f278dcd17618n, 0x23b2n],
      ],
      [
        [0xbcef80dfe981d33be1a245f5052397n, 0x721b85571d986d609e8dbf918ab41fn, 0x1e6bn],
        [0x8311af299f7b6ed2b437984976a24n, 0x44764fe9dd9a3a3b7bd38ddf3c34bcn, 0x2548n],
      ],
      [
        [0xbbc201956de26fc478997b93c2cf61n, 0xc71e9804aa25d5496c562adb261f1dn, 0x1a55n],
        [0xe576bfee0134460015c90c603c75ddn, 0x990a7d56d1ebacfa7f4faebf223257n, 0x126an],
      ],
      [
        [0x77312e4e8cfdeb78669be283e4503en, 0x691d8828de964110c92f67376e73ean, 0x1995n],
        [0xc08e7a5163a01a1bcf9bb44c5d55efn, 0xacdc54b67054a6da04b0ad50780b9an, 0x6c5n],
      ],
    ],
    sIdx: 1,
  },
  {
    round: 1300n,
    sigX: [0xdd13abb9071174ea61c25f29e2d7e2n, 0x35f06fa1f423f74ecf82b23a4466f3n, 0x156dn],
    sigY: [0x1176975702ab714da8994ae13b6d38n, 0x6b83810e21515a2ac52c4c525c0a9bn, 0x14e5n],
    c: [
      [
        [0x3b4199317aec46faeb08a52ae47e2bn, 0x2b2a0f17f97f78a43ba9a244c04ba7n, 0x247an],
        [0xee275e8ce5402bc2ba6abc3e2d11e4n, 0x54629dc914dc667caae286ea25c7d8n, 0x2893n],
      ],
      [
        [0x2964607851c99cab88ea8bd8da8947n, 0x7ac66fa1ad118757403c6bfdbfb8a6n, 0x2daen],
        [0x8b250e979146eb312468b388bacbf0n, 0x3e4e028df9318ef074b18dd4d446b4n, 0x18c0n],
      ],
      [
        [0xb1a1981889cb3e3bc8177b2a8026b7n, 0x489fd2725714d5b84dc6c830b61b3bn, 0x2e4cn],
        [0xda716c9903a462691ff0d19b05fdden, 0x2ecc1830fdc26fcb1d24793cdaafd2n, 0x837n],
      ],
      [
        [0x6ed5654294f9c3c944d05c98637b09n, 0xee24575c430e97808a0cd7343e96ban, 0x2477n],
        [0x41e718b07524e35e6ab048a3e0557an, 0x56f5eb3a79cbe3469f49ef589203b8n, 0x7ban],
      ],
      [
        [0xe5f02d4a29fe1ab05721d96032c139n, 0xbabe111824c43e91f3acd246d8eeean, 0x174n],
        [0x3101d01d3d48bda3aa0e4348d37efdn, 0xc6cae639c2275b798b812e6c55bd0cn, 0x2dban],
      ],
      [
        [0x41742456ca193d852c8c1b9d7da1dn, 0x85d2cc843a734f580a13ff013cfdf2n, 0x196fn],
        [0x1a1b55f52e0f5e754d8f466583e565n, 0xd775cd0311831490e82a5479f5195cn, 0x235an],
      ],
    ],
    cInv: [
      [
        [0x953bc1fde652048783b9d94f43c0c3n, 0x8701b8da08fe08488859ab5ec5e249n, 0x1e9en],
        [0xc2b7553f3503bf1cd7ed9bc91806dn, 0xcb969c8f595e386676ce10e16df926n, 0x4a3n],
      ],
      [
        [0x4ce9c4b9082fc5b86089d74e4de756n, 0xcdf7cf2629bc0f654fcf05f982e359n, 0x26aen],
        [0x792b35c0e81f0bc85903ff50a80561n, 0x4da57d4e12e8042c074aa70b087fd0n, 0x17e4n],
      ],
      [
        [0xcd55f5fd175b9ec881a65ff91e6f15n, 0x33e9561080c6fc8ba28490287c490fn, 0x292fn],
        [0xe79077c0025eed81c682e75b69ffe9n, 0x1ff892d0d22fdf57233901ad88f719n, 0x13f0n],
      ],
      [
        [0x6e8cd68a1d7cb83ac89c2b0f37a72fn, 0x6b6deba8366d6760c858338ea1a7d3n, 0x8f6n],
        [0x8715cfa45c6594d85a87885c3771f2n, 0x2f75c74a3cd7c5d6f7b468742d51e7n, 0x2eebn],
      ],
      [
        [0xc7c8fce8f6b0d70170bbccdf07498an, 0xee35553cfe5d25bd106dadfcbda8c9n, 0x1745n],
        [0xc39b1777e0e3563d5ebe1a74b93eean, 0xc070a94bae61c251fc3cee28818704n, 0x665n],
      ],
      [
        [0xa47703a5847bc5677b37b31330f9c5n, 0xb9bc202a737cd03b7918e7cdd182den, 0x1ean],
        [0xd76375a436e0b765969baf1fb073d2n, 0xb5d4712785697371cab79331c65426n, 0x2ae6n],
      ],
    ],
    sIdx: 0,
  },
  {
    round: 1400n,
    sigX: [0x4eb4ab943825a1268ff11a697d665bn, 0x7c480c065b0fd11b44e278838a6255n, 0x2ce6n],
    sigY: [0x583135211cc4ace7d920db81f0d46bn, 0xca83a9393210ad9731fe89e1205fd2n, 0x7ccn],
    c: [
      [
        [0x78a8acd8afae2f5c9ec9aa91cdb84an, 0x2c07ece2b157c32bd7555360e1c32dn, 0xf0bn],
        [0x7e7cb34585eb713444bb9fb19a1dbbn, 0xc0715af8e6247ae924a081df026973n, 0xd04n],
      ],
      [
        [0xf804de514ac537dc78744a77305d17n, 0x38daa9659570060c4f1a90ebc3e9dcn, 0x2e07n],
        [0x78b0d041be7fa39cb2c05f3180d85dn, 0xd4ffee9166d2a1b3a017fccd1e8890n, 0x1f6dn],
      ],
      [
        [0xeb86742ad872794e1ea35cec9b457cn, 0x7840e0a76f5ee0b20db8254c95f728n, 0x1a7fn],
        [0x1c3373352130afc09e61ae9466fecen, 0x4d1e6edfef13e8faa33a0e595129f7n, 0xedfn],
      ],
      [
        [0xe2ad5d9a4bd4f188819f56843c77e3n, 0x5247d3b8163c7f64e7e96ded93f4en, 0x703n],
        [0xfe3ca8a413c32401ab0d4143c9c380n, 0x16cf2e271e822ad3370a20ff423f0bn, 0x2677n],
      ],
      [
        [0x18a5f1cce9814ce3c31ad16d04d240n, 0x5812147c25eaf5102a56860355c0b7n, 0x2d74n],
        [0x7b23a1d6aac90056c32885eac397bcn, 0x2df6f26e4889b61b50f6905bc47e8n, 0x286fn],
      ],
      [
        [0x48ef0787246695ce783804b3b7d94bn, 0x4ea90fc8c47ee7e04399c953a9b8a7n, 0x2652n],
        [0x8fe97323adb197b238568ef911ea4n, 0xdac1312773796e930e5917ae5659bfn, 0x29edn],
      ],
    ],
    cInv: [
      [
        [0xb5acb655c5315b7146d6bcf26ebe8n, 0x226133c5fb7351dabde49b29bf0068n, 0x13e8n],
        [0x599e4a6d920af53441eaaac1e1bcadn, 0xab06fe0d97883a6b007910f01931d2n, 0x1f55n],
      ],
      [
        [0x654bd458a01ecbc2f22ee85b4aa490n, 0x166c85620d3da2c03cf39cb38e3783n, 0x1cb1n],
        [0xd7d4930d1cc9dbc93f84392f65e3c0n, 0x2ce63d92cbd574e8a63273747a9d17n, 0x2183n],
      ],
      [
        [0x86a9daf0a5e49556bdedf31006bba4n, 0x53d1900bf36a1321b0485516225689n, 0x18efn],
        [0x74b860af2980a71acdfa2d5252c0cbn, 0x38fe94a8afee590673dac522bc0af9n, 0xd2dn],
      ],
      [
        [0xb9b78bf2163c6ff337e3cc20e25162n, 0x91e57429e03267e7b1b64d99922540n, 0x1e96n],
        [0x571ed1bf122fe4252be39990f1c98dn, 0x7fb7ba7151e5a89b4820c14118f30an, 0x2a31n],
      ],
      [
        [0xc70c8b976ee7aea249f9d8594df806n, 0x542efd615d7a8addb932d8df9bcdf9n, 0x907n],
        [0xa311a6fd8407d0958665731ed9237n, 0x7e8f12fec3e5b44b9b4d10fc5ab899n, 0x18fcn],
      ],
      [
        [0xda78444b7be4cde439c74874f029b2n, 0x429d2f04cf8c195638f51810b47de3n, 0x1b83n],
        [0x7f0dc5b99e7a7d6ba0bd56568688f5n, 0xdc869bf1660f8bdd5e0d9c3e97f9e8n, 0x799n],
      ],
    ],
    sIdx: 1,
  },
  {
    round: 1500n,
    sigX: [0x776a3e8e71cc9fc2c8f1aed5730849n, 0x51c66d6ac931ca4e8237884601f8b7n, 0x1a5en],
    sigY: [0xe93a278b9f2a42b2705b56113d1895n, 0x3bf4e347c9be8724ea53203664ade4n, 0x1a5en],
    c: [
      [
        [0x876911d1ad399879abfd49d96c9fd0n, 0xfcc8bfd6e70a0dfe33acb424184bfan, 0xc45n],
        [0x5cbd528f57405bcc1bfb639772befbn, 0x42e88b3109150d423015326d0b17b6n, 0x2404n],
      ],
      [
        [0xa0604c051dc8cdfba888cf7d8d030an, 0xc8de7317a10ed8a29d8e6305f98a96n, 0x1056n],
        [0x9bf6645d3fc0706c845499b751de47n, 0x34146b614bd01c59b041b50c56b0bbn, 0xd43n],
      ],
      [
        [0x3e9bcc2d08a0323d46a104449c1c4fn, 0x880533e6f2d9b00190f6dbf27edac9n, 0x24can],
        [0xe0e9810f05313fb03a4c9fca08f46bn, 0x739d0f9810ead791d8be5f0bff7112n, 0x1e2dn],
      ],
      [
        [0x56c72d00d72a1d17b8989487e68f0n, 0xb327178750d8a9d52dbe5cc1834fden, 0x1521n],
        [0xf09b48bcbd9ae547f699b137507e7an, 0xcd103f0675359ee51c28844e1f5f09n, 0xa8fn],
      ],
      [
        [0x64b6f435c37a3c17172b2accf011e4n, 0x1ec43ab0fe048a6cfdb2729f7ab486n, 0x1c9n],
        [0x7769f017413b19bc16c921e6549e05n, 0x809fdf767519abaea8218c0b33e527n, 0xa81n],
      ],
      [
        [0xea1beb4bd9771d16c5083a9cdf2e50n, 0xe14d783bdda6c2be0cee3a4bbfd095n, 0x29acn],
        [0xf014af59eeefe8aac9980c80a6bf59n, 0x2cc1547cf1e41d05653aa9952dbd5bn, 0x16b4n],
      ],
    ],
    cInv: [
      [
        [0xdb117a92e7259477c44529dbbdc3d7n, 0xd60083965f082fb9b44aee9c15ce4dn, 0x1e3bn],
        [0xccf23a77f43a5f34d2060aae9ff9fbn, 0x83e4862041fbd7f48dbd17f445a6ban, 0x261en],
      ],
      [
        [0xb16e5fba88f400c1a9c1b104fada87n, 0xa50b9da65c45269bab136258747b63n, 0x599n],
        [0x74e8d90ad5b3f8c46333f020221ba1n, 0xf6ce65ba4331eb9950d6a6bd04d583n, 0x1ac8n],
      ],
      [
        [0xb93b87f41a184582c9f1c4768571ffn, 0x3ec6d4d1965c6417097624a6ee9fe3n, 0x1b98n],
        [0x8f0dd399af952d1284d8556a507bdbn, 0x57c0fd9a08fde041223ea8ed354265n, 0x57an],
      ],
      [
        [0xcda86e71ebacca75eb199c3f023edan, 0xe0ee29f677a2a026251efd89d7ffdbn, 0x15b8n],
        [0x2f902a934406d6270fbc0079c52d7cn, 0x89532a2d1b10a43768dbba6aa190d4n, 0xbfen],
      ],
      [
        [0x9e8481989b0ae04e39a943a8341056n, 0xba00b3421837ab33df70d758ebd1b4n, 0x2613n],
        [0xda7da94834049ca6c725b050bcd412n, 0x99b7f768cc990c762b218d3512d52n, 0x41cn],
      ],
      [
        [0xadf38b58b0ae4c56240ad37fbef00en, 0x22f2ebe51363223a3a507ab60535f7n, 0x2328n],
        [0xafdaaf903006e6c0bc5b1419ca3653n, 0x3c2330bb9b7cc2bb01a25f789853c9n, 0x2b2dn],
      ],
    ],
    sIdx: 1,
  },
]

/** From packages/contracts/doubler/noir/drand_bn254/src/test_vectors.nr: the one vector with s_idx 2. */
export const ROUND_2000000: SettleWitness = {
  round: 2000000n,
  sigX: [0xb0c030f3ab83c5da53c3ffd40bff47n, 0xadff80e7c61af10cfeed4784924c52n, 0x2347n],
  sigY: [0x26538fd39800433e7218c8964c6ef2n, 0xc588995a444892e15f0d0dc0fb7d7n, 0x1509n],
  c: [
    [
      [0xe39f3b0493a9184cfe6e815707753dn, 0xa51d25efeffb4deb1b66c873deb630n, 0x995n],
      [0x29cc78c534859d9bb8db9cb23d7f06n, 0x45842743bceaf9766f4d95b4a7abf8n, 0x209an],
    ],
    [
      [0x485d58ac94603d1b7fff1a8b85cfd8n, 0x13332bb042bee6c6261edca153900cn, 0x2801n],
      [0xb9e7b4add15ce5f9e931bec8968e51n, 0xa12f0faa8959b94bd78b39d44c1520n, 0x1e5dn],
    ],
    [
      [0xc974345dc0751bea49ad2cea75c52en, 0x22ecabc13c3de13d0ecea1e4779f18n, 0x2d91n],
      [0x65cbcae68a077b08e6b94c9d4a53dcn, 0xc671e76f4fafdf35a4fe64a3a8e5dan, 0x1135n],
    ],
    [
      [0x91127353310b165a2e7ef9b61091b6n, 0x5342b12d705819477d2b2d4f395882n, 0x2a1cn],
      [0x23d2158cbb3f0cc62ff38a70f3ff3bn, 0x964314b25aeda4b797ef9f50663a3dn, 0x23f9n],
    ],
    [
      [0xf99335748e844a7cb8cd480ce2f117n, 0x96692a9b65229e41ed7c7c3691cbben, 0x20ean],
      [0x449d8e1473da6500038ade00fc0f27n, 0x89d25286cd845b0a43ef9d7610706fn, 0x1ee1n],
    ],
    [
      [0x8e6c52aa1802841fb459829234f08fn, 0x1d484e81c455761c7a16a6fab3c333n, 0x149en],
      [0x8214d1626aba8a89d6b8bd17d9e2ban, 0xe60c07f50d646b31a086f6a1a7de6dn, 0x14bn],
    ],
  ],
  cInv: [
    [
      [0x9e72e0c08a7f065b7fba26bb57cf2fn, 0xb8f4ec0e971eb2821c6c20fac4d92fn, 0x1b41n],
      [0x8a330ce83881625aeea849c55926c8n, 0x4d68595a34161453a4b9d1623d32e8n, 0x191bn],
    ],
    [
      [0xce6ed882ac863b715c9c12a1e98603n, 0xe8270c868bf0750834fd23b036f371n, 0x28aan],
      [0x96841cbcf70146043c25692203913en, 0x66cfb5a3fa0c1794012afd9d3dc734n, 0x1190n],
    ],
    [
      [0x54dbbd7766a3cf42c3ae6a5ba79636n, 0x2bd568e686a3bc922be8b874be2c70n, 0x2c5an],
      [0x6c34f2f67bd597348803b2e29aa7bdn, 0xe9661960f4d22aa1de7b0ce238e2a6n, 0x1a82n],
    ],
    [
      [0x129d22d4110bb648ce22b24b90af30n, 0x5bffa8664ade95073e4821a0255075n, 0x657n],
      [0x577121f6d576c8f32af7f81942313fn, 0xc82d8f764399fdf8d9c1b89635e67dn, 0x1154n],
    ],
    [
      [0xfadfbe99693df7f557048128a66989n, 0xac6b9935f2cec9b7474282da4f647fn, 0x1426n],
      [0x403969a767cdd666692548444ab07bn, 0x6c10bd3bdd59c9d8d5e844577cee31n, 0xa01n],
    ],
    [
      [0x42a2e33d2323ad3b8fba321b922638n, 0xc45929fb990bfe8e11d03c472aabf8n, 0xfb4n],
      [0x36877379e8714b7f99805395bef187n, 0xe7528f6bf5ceeee6a5b88ecb2536e5n, 0x6efn],
    ],
  ],
  sIdx: 2,
}

/// Defi Wonderland imports
// import { DripperContract } from "@defi-wonderland/aztec-standards/current/artifacts/artifacts/Dripper.js"
// import { TokenContract } from "@defi-wonderland/aztec-standards/current/artifacts/artifacts/Token.js"

/// Local imports
import { ContractArtifact, loadContractArtifact, NoirCompiledContract } from "@aztec/aztec.js"
import { DripperContract } from "../artifacts/Dripper.js"
import { TokenContract } from "../artifacts/Token.js"

// Wonderland imports
// const getTokenArtifact = async () => {
//   return (await import(`@defi-wonderland/aztec-standards/current/artifacts/artifacts/Token.js`))
//     .TokenContractArtifact as ContractArtifact
// }

// const getDripperArtifact = async () => {
//   return (await import(`@defi-wonderland/aztec-standards/current/artifacts/artifacts/Dripper.js`))
//     .DripperContractArtifact as ContractArtifact
// }

// export { DripperContract, TokenContract, getTokenArtifact, getDripperArtifact }
export { DripperContract, TokenContract }

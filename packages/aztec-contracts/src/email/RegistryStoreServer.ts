// // this will need to live in the backend somewhere and not be exported.
// // does this even need to exist?

// export class EmailRegistryStoreServer {
//   private backendUrl: string
//   private networkId: string

//   constructor(backendUrl: string, networkId: string) {
//     this.backendUrl = backendUrl + "/api"
//     this.networkId = networkId
//   }

//   async addJwtToBackend(jwkId: string) {

//     // TODO: perhaps we should validate the inputs here too

//     const response = await fetch(`${this.backendUrl}/google/add-jwk`, {
//       method: "POST",
//       headers: {
//         "Content-Type": "application/json",
//       },
//       body: JSON.stringify({ jwkId, networkId: this.networkId }),
//     })
//     if (!response.ok) {
//       throw new Error("Failed to add jwkId")
//     }
//   }

//   async removeJwtFromBackend(jwkId: string) {
//     const response = await fetch(`${this.backendUrl}/google/remove-jwk`, {
//       method: "POST",
//       headers: {
//         "Content-Type": "application/json",
//       },
//       body: JSON.stringify({ jwkId, networkId: this.networkId }),
//     })
//     if (!response.ok) {
//       throw new Error("Failed to remove jwkId")
//     }
//   }

// }

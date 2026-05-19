export const attestation2 = {
  public_data: {
    attestation: {
      recipient: "0x0000000000000000000000000000000000000000",
      request: {
        url: "https://api.x.com/1.1/account/settings.json",
        header: "",
        method: "GET",
        body: "",
      },
      responseResolves: {
        oneUrlResponseResolve: [
          {
            keyName: "screen_name",
            parseType: "",
            parsePath: "$.screen_name",
          },
        ],
      },
      data: '{"SHA256($.screen_name)":"bb5d434272d02bab51208c32519f36e8b10be3798c458b3936f7dcf01ac9d92d"}',
      attConditions: '[{"op":"SHA256","field":"$.screen_name"}]',
      timestamp: 1770891859425,
      additionParams: '{"algorithmType":"proxytls"}',
    },
    signature:
      "0xd98d85d6c348f29b01c841c4f9f3cab8691d559d622f7cde26a51c8b7dff435f23b70df3dd114ce43ffc5bb288e839ee8e7e946332bbd5a8f34b29ec2a74d6281b",
  },
  private_data: {
    plain_json_response: [
      {
        id: "screen_name",
        content: '"niallinio"',
      },
    ],
  },
}

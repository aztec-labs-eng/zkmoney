package money.zk.passportcheck

import android.util.Base64
import id.zkpassport.sdk.core.IdData

/** John Smith, a made-up passport that needs no NFC. Works only with requests in dev mode. */
val testPassport: IdData
    get() = IdData.Chip(
        sod = Base64.decode(TEST_PASSPORT_SOD, Base64.DEFAULT),
        // The chip file DG1: its header, then the two lines at the bottom of the photo page
        dg1 = byteArrayOf(0x61, 0x5B, 0x5F, 0x1F, 0x58) + TEST_PASSPORT_MRZ.toByteArray(),
        isTestDocument = true,
    )

private const val TEST_PASSPORT_MRZ = "P<ZKRSMITH<<JOHN<MILLER<<<<<<<<<<<<<<<<<<<<<ZP1111111_ZKR951112_M350101_<<<<<<<<<<<<<<<<"

private const val TEST_PASSPORT_SOD =
    "MIIFqgYJKoZIhvcNAQcCoIIFmzCCBZcCAQMxDTALBglghkgBZQMEAgEwbgYGZ4EIAQEBoGQEYjBgAgEAMAsGCWCGSAFlAwQCATBO" +
    "MCUCAQEEINwYjAVVVMdLC2MhUGDqpyWacq6GdVwFRVjlyf20LD48MCUCAQIEIAECAwQFBgcIAQIDBAUGBwgBAgMEBQYHCAECAwQF" +
    "BgcIoIIDXjCCA1owggJCoAMCAQICAQIwDQYJKoZIhvcNAQELBQAwNDElMCMGA1UEAxMcWmVybyBLbm93bGVkZ2UgUmVwdWJsaWMg" +
    "Q1NDQTELMAkGA1UEBhMCWkswHhcNMjUxMTExMTMyODQ1WhcNMzUxMTA5MTMyODQ1WjAzMSQwIgYDVQQDExtaZXJvIEtub3dsZWRn" +
    "ZSBSZXB1YmxpYyBEU0MxCzAJBgNVBAYTAlpLMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAySyCUs2T2nDwuVIIF6kZ" +
    "o8ePSGCTkAIG/qta2QkxTxPP2jPJIIKJlK2Oe2Dw5D38rLolJ77RE2fJeHIy1G7d8xKTXOURClZI+5vhlU+6qEO0nlAafN24KpHA" +
    "DgI6HFl3dbfgedBHnxVRCvmttlbyZepRK+IENhcvdvhTsYwT4K+zBtHkB569CoL3ItGEBOKcVJbxVT83qSafK1yMs1YTwfJQ1bgc" +
    "NCiyEE9Xk1lEdbDnUVrW2+wVYxs6wnyicgUI8xaAsidQUIpxaghnJMSlQc10H9QAIMoVN7SupDPyjz7BoB9gqM0MQ3XUxpGQI7Pk" +
    "RwDr6HM0ClOK40XeioHR7QIDAQABo3gwdjAMBgNVHRMBAf8EAjAAMA4GA1UdDwEB/wQEAwIHgDApBgNVHQ4EIgQgXWwxgXVeeczM" +
    "PR6UkIGLPoVhTEqW7jLBVcw+anpExyEwKwYDVR0jBCQwIoAgVAb5SxCtfn9vlu/RlDRXTHI1FT5VnX7t3vamnvum77AwDQYJKoZI" +
    "hvcNAQELBQADggEBAMl6dcph7bRPmwo0Sr0NTJ42o8wTWB6HIaYirRPAs7CbyQPS/Zcfm2+kLqjr9jrmSiERqIb1IBl8Ptu7w2sr" +
    "sAw67vPZ34fcXpnmPxer4IHSastAQBTdDifhcT30vM2pXXiQGxRy6sHAFe6zQcDCBPGSQD2cTomWQeZp3dMVQ6ayDok4ai2xfLys" +
    "+ajk4Rsa91fFYKCe6I3AXZFgRW0Xr66jMGxaecR69w/BUdAW8gZzW2paHJq1dLMwcfWayljzD+F10Xs4m9BMxCMIIHMyWNCAz8Hs" +
    "gX/Xap3mct1kn6/Xfm+4jUGW61HCbHxloRjmVvJs2LT+Ba2+UEFvb3ubLOkxggGvMIIBqwIBAYAgAAAAAAAAAAAAAAAAAAAAAAAA" +
    "AAAAAAAAAAAAAAAAAAAwCwYJYIZIAWUDBAIBoGYwFQYJKoZIhvcNAQkDMQgGBmeBCAEBATAcBgkqhkiG9w0BCQUxDxcNMjQwNTAx" +
    "MDAwMDAwWjAvBgkqhkiG9w0BCQQxIgQgu8DTHKZxHupf4PRptOE1YqLrLMsY/Fb8bv7+Sm4LuVAwCwYJKoZIhvcNAQELBIIBACkY" +
    "mhXznYljLDeEDjx5KBjfAc94+jKfMdJ3rn9zELoTMMiBcgIETufSnkVJqD63wbA9tqueWKAvh2DaEvrdh+HrHHrTR7FSJDf9Xnsm" +
    "UdsPiERkSq8AaPRoI0eRlHYSnsMVg/1aC+U3ZHgJA3FATh1CyJP7Fnf4AnywthAtqkWDZo/ueyhEZoV5gmeiJaWdg1yT9YP/AJlf" +
    "qtjlfkSfs8oJXhur1263gzUuXfi3o7RkDsDene15kK26MVUmK/4bJ/k8sNkb8bQY1S+Fj60j65q4fgI+kbnIUjK9UX6VMKVrP9AP" +
    "RP4/s/EdWZiQEU3hzyTlue0kXkP9q4ix++qycSg="

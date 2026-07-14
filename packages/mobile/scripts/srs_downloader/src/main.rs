use reqwest::blocking::Client;
use reqwest::header::{HeaderMap, RANGE};
use serde::{Deserialize, Serialize};
use std::fs;

// G2 is a small fixed group, hardcoded constant (same for BN254 and reused)
const G2: [u8; 128] = [
    1, 24, 196, 213, 184, 55, 188, 194, 188, 137, 181, 179, 152, 181, 151, 78, 159, 89, 68, 7,
    59, 50, 7, 139, 126, 35, 31, 236, 147, 136, 131, 176, 38, 14, 1, 178, 81, 246, 241, 199, 231,
    255, 78, 88, 7, 145, 222, 232, 234, 81, 216, 122, 53, 142, 3, 139, 78, 254, 48, 250, 192,
    147, 131, 193, 34, 254, 189, 163, 192, 192, 99, 42, 86, 71, 91, 66, 20, 229, 97, 94, 17, 230,
    221, 63, 150, 230, 206, 162, 133, 74, 135, 212, 218, 204, 94, 85, 4, 252, 99, 105, 247, 17,
    15, 227, 210, 81, 86, 193, 187, 154, 114, 133, 156, 242, 160, 70, 65, 249, 155, 164, 238, 65,
    60, 128, 218, 106, 95, 228,
];

const BYTES_PER_POINT: u32 = 64;

#[derive(Serialize, Deserialize, PartialEq, Debug)]
pub struct Srs {
    pub g1_data: Vec<u8>,
    pub g2_data: Vec<u8>,
    pub num_points: u32,
}

fn download_g1_data(url: &str, num_points: u32) -> Vec<u8> {
    println!("Downloading {} G1 points ({} MB)...", num_points, (num_points * BYTES_PER_POINT) as f64 / 1024.0 / 1024.0);
    
    let g1_end: u32 = num_points * BYTES_PER_POINT - 1;

    let mut headers = HeaderMap::new();
    headers.insert(
        RANGE,
        format!("bytes={}-{}", 0, g1_end).parse().unwrap(),
    );

    let response = Client::new()
        .get(url)
        .headers(headers)
        .send()
        .expect("Failed to download G1 data");

    if !response.status().is_success() {
        panic!("Failed to download G1 data: HTTP {}", response.status());
    }

    response.bytes().expect("Failed to read G1 data").to_vec()
}

fn save_srs(srs: &Srs, path: &str) {
    println!("Saving SRS to {}...", path);
    let serialized = bincode::serialize(srs).expect("Failed to serialize SRS");
    fs::write(path, serialized).expect("Failed to write SRS file");
    println!("✅ SRS saved ({} bytes)", fs::metadata(path).unwrap().len());
}

fn main() {
    println!("🚀 Aztec CRS Downloader for Mobile\n");

    // Determine output directory (relative to script location, not binary location)
    let output_dir = std::env::current_dir()
        .expect("Failed to get current directory")
        .join("../wallet-mobile/ios");
    
    // Create ios directory if it doesn't exist
    if !output_dir.exists() {
        println!("📁 Creating output directory: {}", output_dir.display());
        std::fs::create_dir_all(&output_dir)
            .expect("Failed to create ios directory");
    }

    // BN254 SRS (for main proving)
    // Size: 2^20 = 1,048,576 points (~67 MB)
    let bn254_num_points = 1048576;
    println!("📥 Downloading BN254 SRS...");
    let bn254_srs = Srs {
        num_points: bn254_num_points,
        g1_data: download_g1_data("https://crs.aztec.network/g1.dat", bn254_num_points),
        g2_data: G2.to_vec(),
    };
    
    let bn254_path = output_dir.join("bn254.local");
    save_srs(&bn254_srs, bn254_path.to_str().unwrap());

    // Grumpkin SRS (for inner proofs / ECCVM IPA)
    // Size: 2^16 + 1 = 65,537 points (~4 MB)
    // Both point sets ship: each bb generation hardcodes its ECCVM VK as MSMs over one set —
    // v5-line bb (5.0.0-nightly.20260701+) needs v2, the frozen v4 fork needs v1. Proving over
    // the wrong set fails the IPA G_0 check. cached_net_crs.ts picks the file per generation.
    let grumpkin_num_points = 65537;
    println!("\n📥 Downloading Grumpkin SRS (v2, current bb)...");
    let grumpkin_srs = Srs {
        num_points: grumpkin_num_points,
        g1_data: download_g1_data("https://crs.aztec.network/grumpkin_g1_v2.dat", grumpkin_num_points),
        g2_data: vec![], // Grumpkin doesn't use G2
    };

    let grumpkin_path = output_dir.join("grumpkin.local");
    save_srs(&grumpkin_srs, grumpkin_path.to_str().unwrap());

    println!("\n📥 Downloading Grumpkin SRS (v1, frozen v4 generation)...");
    let grumpkin_v1_srs = Srs {
        num_points: grumpkin_num_points,
        g1_data: download_g1_data("https://crs.aztec.network/grumpkin_g1.dat", grumpkin_num_points),
        g2_data: vec![],
    };

    let grumpkin_v1_path = output_dir.join("grumpkin-v1.local");
    save_srs(&grumpkin_v1_srs, grumpkin_v1_path.to_str().unwrap());

    println!("\n✅ All CRS files downloaded successfully!");
    println!("\n📂 Files saved to: {}", output_dir.display());
    println!("\n📝 Next steps:");
    println!("   1. In Xcode, right-click on the wallet-mobile project");
    println!("   2. Select 'Add Files to wallet-mobile'");
    println!("   3. Choose bn254.local, grumpkin.local and grumpkin-v1.local from the ios/ folder");
    println!("   4. IMPORTANT: Uncheck 'Copy items if needed' (use reference)");
    println!("   5. IMPORTANT: Check 'Add to targets: wallet-mobile'");
    println!("\n🎉 The app will now bundle CRS locally (no network download needed)!");
}


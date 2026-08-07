use crate::get_api;
use serde::{Deserialize, Serialize};
use std::fs;

/// SRS structure for bundled CRS files (matches srs_downloader format)
#[derive(Serialize, Deserialize, Debug)]
pub struct Srs {
    pub g1_data: Vec<u8>,
    pub g2_data: Vec<u8>,
    pub num_points: u32,
}

impl Srs {
    /// Load SRS from a bincode-serialized .local file
    pub fn from_file(path: &str) -> Result<Self, String> {
        let file_data = fs::read(path)
            .map_err(|e| format!("Failed to read SRS file at {}: {}", path, e))?;
        
        let srs: Srs = bincode::deserialize(&file_data)
            .map_err(|e| format!("Failed to deserialize SRS from {}: {}", path, e))?;
        
        Ok(srs)
    }
    
    /// Get a subset of the SRS with the specified number of points
    pub fn get(self, num_points: u32) -> Self {
        if self.num_points == num_points {
            return self;
        }
        
        // Truncate G1 data to requested size
        let g1_end = (num_points * 64) as usize;
        let g1_data = if g1_end <= self.g1_data.len() {
            self.g1_data[..g1_end].to_vec()
        } else {
            self.g1_data
        };
        
        Srs {
            g1_data,
            g2_data: self.g2_data,
            num_points,
        }
    }
}

/// Initialize BN254 SRS from a bundled .local file
pub fn init_srs(path: &str, num_points: u32) -> Result<(), String> {
    let srs = Srs::from_file(path)?.get(num_points);
    let api = get_api();
    let mut api = api.lock().map_err(|e| format!("Failed to acquire API lock: {}", e))?;
    api.srs_init_srs(&srs.g1_data, srs.num_points, &srs.g2_data)
        .map_err(|e| format!("srs_init_srs failed: {:?}", e))?;
    Ok(())
}

/// Initialize Grumpkin SRS from a bundled .local file
pub fn init_grumpkin_srs(path: &str, num_points: u32) -> Result<(), String> {
    let srs = Srs::from_file(path)?.get(num_points);
    let api = get_api();
    let mut api = api.lock().map_err(|e| format!("Failed to acquire API lock: {}", e))?;
    api.srs_init_grumpkin_srs(&srs.g1_data, srs.num_points)
        .map_err(|e| format!("srs_init_grumpkin_srs failed: {:?}", e))?;
    Ok(())
}


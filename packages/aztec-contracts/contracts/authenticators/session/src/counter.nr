#[derive(Serialize, Deserialize)]
struct SessionCounter {
    max_calls: u32,
    calls_left: u32,
}

impl SessionCounter {
    pub fn new(max_calls: u32, calls_left: u32) -> Self {
        SessionCounter { max_calls, calls_left }
    }

    pub fn set_max_calls(self: Self, max_calls: u32) {
        self.max_calls = max_calls;
        self.calls_left = max_calls;
    }

    pub fn decrement(self: Self) {
        self.calls_left = self.calls_left - 1;
    }

    pub fn get_calls_left(self: Self) -> u32 {
        self.calls_left
    }

    pub fn serialize(self: Self) -> [Field; 2] {
        [self.max_calls, self.calls_left]
    }

    pub fn deserialize(data: [Field; 2]) -> Self {
        SessionCounter { max_calls: data[0], calls_left: data[1] }
    }
}

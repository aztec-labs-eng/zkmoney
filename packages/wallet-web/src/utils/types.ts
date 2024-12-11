export type Asset = {
	name: string;
	symbol: string;
	address: string;
	decimals: number;
	balance: number;
	publicBalance: number;
	privateBalance: number;
	price: number;
	change: number;
	changeAmount: number;
	logo: string;
};

export type Balances = {
	[address: string]: { privateBalance: number; publicBalance: number };
};

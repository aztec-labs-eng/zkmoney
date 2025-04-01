import React from 'react';
import { Meta, StoryObj } from '@storybook/react';
import { Transactions } from '../components/Transactions';
import { Transaction, DetailedTransactionStatus, TokenAction, TokenInTxService } from '../types';
import { AccountStorage, TransactionService } from '../backend';

// Mock the necessary services and data
// Intercept the getTransactions method of TransactionService
const originalGetTransactions = TransactionService.getTransactions;

// Extend Function with mock property
interface MockFunction<T = any> {
  (): T;
  mock: {
    returnValue: T;
  };
}

// Helper to create a mock function
function createMock<T>(returnValue: T): MockFunction<T> {
  const fn = function() { return fn.mock.returnValue; } as MockFunction<T>;
  fn.mock = { returnValue };
  return fn;
}

const meta: Meta<typeof Transactions> = {
  title: 'Pages/Transactions',
  component: Transactions,
  parameters: {
    layout: 'fullscreen',
    backgrounds: {
      default: 'wallet',
      values: [
        { name: 'wallet', value: '#f8fafc' }, // Light mode bg (slate-50)
        { name: 'dark', value: '#111827' },   // Dark mode bg (gray-900)
      ],
    },
  },
  decorators: [
    (Story) => {
      // Reset mocks after story renders
      return (
        <div className="min-h-screen bg-slate-50 dark:bg-gray-900">
          <Story />
        </div>
      );
    },
  ],
};

export default meta;
type Story = StoryObj<typeof Transactions>;

// Helper function to create mock transactions
const createMockTransactions = (count: number, options: Partial<Transaction> = {}): Transaction[] => {
  const now = Date.now();
  const transactions: Transaction[] = [];

  const tokenSymbols = ['ETH', 'DAI', 'USDC', 'WBTC'];
  const actions: TokenAction[] = ['send', 'mint', 'shield', 'unshield', 'redeem', ''];
  const statuses: DetailedTransactionStatus[] = ['pending', 'signing', 'proving', 'simulating', 'sending', 'success', 'failed'];

  for (let i = 0; i < count; i++) {
    const isActiveTransaction = i % 3 === 0 && i < count / 2;
    const timestamp = now - i * 300000; // Each tx is 5 minutes apart
    const randomAction = actions[Math.floor(Math.random() * actions.length)];
    const randomSymbol = tokenSymbols[Math.floor(Math.random() * tokenSymbols.length)];
    const randomStatus = isActiveTransaction 
      ? statuses[Math.floor(Math.random() * 5)] // Only active statuses
      : i % 5 === 0 ? 'failed' : 'success'; // More success than failures for completed
    
    const transaction: Transaction = {
      action: randomAction,
      token: randomAction ? {
        symbol: randomSymbol,
        name: `${randomSymbol} Token`,
        logo: `https://raw.githubusercontent.com/Uniswap/assets/master/blockchains/ethereum/assets/0x${Math.random().toString(16).slice(2, 10)}/../logo.png`,
        amount: parseFloat((Math.random() * 100).toFixed(4)),
        decimals: 18,
        address: `0x${Math.random().toString(16).slice(2, 42)}`,
        price: parseFloat((Math.random() * 1000).toFixed(2)),
      } : null,
      timestamp,
      status: randomStatus === 'success' ? 'success' : 
              randomStatus === 'failed' ? 'failed' : 'pending',
      txHash: `0x${Math.random().toString(16).slice(2, 66)}`,
      ...options,
    };

    // For active transactions, add queue tracking data
    if (isActiveTransaction) {
      transaction.queueId = `queue-${Math.random().toString(36).substring(2, 9)}`;
      transaction.detailedStatus = randomStatus as DetailedTransactionStatus;
      transaction.progress = Math.floor(Math.random() * 100);
      transaction.startTime = timestamp;
      transaction.estimatedDuration = 180000; // 3 minutes
    }
    
    // For failed transactions, add an error message
    if (transaction.status === 'failed') {
      transaction.error = 'Transaction failed: insufficient funds';
    }

    // For some transactions, add a recipient
    if (randomAction === 'send') {
      transaction.to = `0x${Math.random().toString(16).slice(2, 42)}`;
    }

    transactions.push(transaction);
  }

  return transactions;
};

// Basic story with 20 transactions
export const Default: Story = {
  parameters: {
    mockData: {
      transactions: createMockTransactions(20),
    },
  },
  decorators: [
    (Story, context) => {
      // Mock TransactionService.getTransactions
      const mockGetTransactions = createMock(Promise.resolve(context.parameters.mockData.transactions));
      TransactionService.getTransactions = mockGetTransactions as any;
      
      // Mock AccountStorage
      const originalGetCurrentAccount = AccountStorage.getCurrentAccount;
      const mockGetCurrentAccount = createMock({
        completeAddress: '0x1234567890abcdef1234567890abcdef12345678',
        transactions: context.parameters.mockData.transactions,
      });
      AccountStorage.getCurrentAccount = mockGetCurrentAccount as any;
      
      // Return cleanup function
      React.useEffect(() => {
        return () => {
          TransactionService.getTransactions = originalGetTransactions;
          AccountStorage.getCurrentAccount = originalGetCurrentAccount;
        };
      }, []);
      
      return <Story />;
    },
  ],
};

// Create a detailed sequence of a transaction going through all stages
export const TransactionLifecycle: Story = {
  parameters: {
    mockData: {
      transactions: [
        // Sequence of the same transaction type in different states
        // This resembles how a transaction would progress through the system
        {
          action: 'send' as TokenAction,
          token: {
            symbol: 'ETH',
            name: 'Ethereum',
            logo: 'https://raw.githubusercontent.com/Uniswap/assets/master/blockchains/ethereum/assets/0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2/logo.png',
            amount: 1.5,
            decimals: 18,
            address: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2',
            price: 3500,
          },
          timestamp: Date.now() - 1000, // Just started
          status: 'pending',
          txHash: '0xabc123def456789abcdef1234567890abcdef1234567890abcdef1234567890',
          to: '0x1234567890abcdef1234567890abcdef12345678',
          queueId: 'lifecycle-pending',
          detailedStatus: 'pending',
          progress: 5,
          startTime: Date.now() - 1000,
          estimatedDuration: 180000, // 3 minutes
        },
        {
          action: 'send' as TokenAction,
          token: {
            symbol: 'ETH',
            name: 'Ethereum',
            logo: 'https://raw.githubusercontent.com/Uniswap/assets/master/blockchains/ethereum/assets/0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2/logo.png',
            amount: 1.5,
            decimals: 18,
            address: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2',
            price: 3500,
          },
          timestamp: Date.now() - 60000, // Started 1 minute ago
          status: 'pending',
          txHash: '0xabc123def456789abcdef1234567890abcdef1234567890abcdef1234567890',
          to: '0x1234567890abcdef1234567890abcdef12345678',
          queueId: 'lifecycle-signing',
          detailedStatus: 'signing',
          progress: 20,
          startTime: Date.now() - 60000,
          estimatedDuration: 180000,
        },
        {
          action: 'send' as TokenAction,
          token: {
            symbol: 'ETH',
            name: 'Ethereum',
            logo: 'https://raw.githubusercontent.com/Uniswap/assets/master/blockchains/ethereum/assets/0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2/logo.png',
            amount: 1.5,
            decimals: 18,
            address: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2',
            price: 3500,
          },
          timestamp: Date.now() - 120000, // Started 2 minutes ago
          status: 'pending',
          txHash: '0xabc123def456789abcdef1234567890abcdef1234567890abcdef1234567890',
          to: '0x1234567890abcdef1234567890abcdef12345678',
          queueId: 'lifecycle-proving',
          detailedStatus: 'proving',
          progress: 50,
          startTime: Date.now() - 120000,
          estimatedDuration: 180000,
        },
        {
          action: 'send' as TokenAction,
          token: {
            symbol: 'ETH',
            name: 'Ethereum',
            logo: 'https://raw.githubusercontent.com/Uniswap/assets/master/blockchains/ethereum/assets/0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2/logo.png',
            amount: 1.5,
            decimals: 18,
            address: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2',
            price: 3500,
          },
          timestamp: Date.now() - 150000, // Started 2.5 minutes ago
          status: 'pending',
          txHash: '0xabc123def456789abcdef1234567890abcdef1234567890abcdef1234567890',
          to: '0x1234567890abcdef1234567890abcdef12345678',
          queueId: 'lifecycle-simulating',
          detailedStatus: 'simulating',
          progress: 75,
          startTime: Date.now() - 150000,
          estimatedDuration: 180000,
        },
        {
          action: 'send' as TokenAction,
          token: {
            symbol: 'ETH',
            name: 'Ethereum',
            logo: 'https://raw.githubusercontent.com/Uniswap/assets/master/blockchains/ethereum/assets/0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2/logo.png',
            amount: 1.5,
            decimals: 18,
            address: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2',
            price: 3500,
          },
          timestamp: Date.now() - 170000, // Started ~3 minutes ago
          status: 'pending',
          txHash: '0xabc123def456789abcdef1234567890abcdef1234567890abcdef1234567890',
          to: '0x1234567890abcdef1234567890abcdef12345678',
          queueId: 'lifecycle-sending',
          detailedStatus: 'sending',
          progress: 90,
          startTime: Date.now() - 170000,
          estimatedDuration: 180000,
        },
        {
          action: 'send' as TokenAction,
          token: {
            symbol: 'ETH',
            name: 'Ethereum',
            logo: 'https://raw.githubusercontent.com/Uniswap/assets/master/blockchains/ethereum/assets/0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2/logo.png',
            amount: 1.5,
            decimals: 18,
            address: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2',
            price: 3500,
          },
          timestamp: Date.now() - 200000, // Completed a while ago
          status: 'success',
          txHash: '0xabc123def456789abcdef1234567890abcdef1234567890abcdef1234567890',
          to: '0x1234567890abcdef1234567890abcdef12345678',
          startTime: Date.now() - 380000, // Started ~6 minutes ago
          endTime: Date.now() - 200000,   // Ended ~3 minutes ago
        },
        ...createMockTransactions(10), // Add some other random transactions
      ],
    },
  },
  decorators: [
    (Story, context) => {
      // Mock TransactionService.getTransactions
      const mockGetTransactions = createMock(Promise.resolve(context.parameters.mockData.transactions));
      TransactionService.getTransactions = mockGetTransactions as any;
      
      // Mock AccountStorage
      const originalGetCurrentAccount = AccountStorage.getCurrentAccount;
      const mockGetCurrentAccount = createMock({
        completeAddress: '0x1234567890abcdef1234567890abcdef12345678',
        transactions: context.parameters.mockData.transactions,
      });
      AccountStorage.getCurrentAccount = mockGetCurrentAccount as any;
      
      // Mock TransactionService.isMonitoring
      const originalIsMonitoring = TransactionService.isMonitoring;
      const mockIsMonitoring = createMock(true);
      TransactionService.isMonitoring = mockIsMonitoring as any;
      
      // Return cleanup function
      React.useEffect(() => {
        return () => {
          TransactionService.getTransactions = originalGetTransactions;
          AccountStorage.getCurrentAccount = originalGetCurrentAccount;
          TransactionService.isMonitoring = originalIsMonitoring;
        };
      }, []);
      
      return <Story />;
    },
  ],
};

// Show active transactions currently in progress
export const ActiveTransactions: Story = {
  parameters: {
    mockData: {
      transactions: [
        // Active transactions at various stages
        ...Array(5).fill(null).map((_, i) => ({
          action: '' as TokenAction,
          token: null,
          timestamp: Date.now() - i * 30000,
          status: 'pending' as const,
          txHash: `0x${Math.random().toString(16).slice(2, 66)}`,
          queueId: `queue-active-${i}`,
          detailedStatus: ['pending', 'signing', 'proving', 'simulating', 'sending'][i] as DetailedTransactionStatus,
          progress: [10, 25, 50, 75, 90][i],
          startTime: Date.now() - i * 30000,
          estimatedDuration: 180000,
        })),
        // Some completed transactions
        ...createMockTransactions(10),
      ],
    },
  },
  decorators: [
    (Story, context) => {
      // Mock TransactionService.getTransactions
      const mockGetTransactions = createMock(Promise.resolve(context.parameters.mockData.transactions));
      TransactionService.getTransactions = mockGetTransactions as any;
      
      // Mock AccountStorage
      const originalGetCurrentAccount = AccountStorage.getCurrentAccount;
      const mockGetCurrentAccount = createMock({
        completeAddress: '0x1234567890abcdef1234567890abcdef12345678',
        transactions: context.parameters.mockData.transactions,
      });
      AccountStorage.getCurrentAccount = mockGetCurrentAccount as any;
      
      // Mock TransactionService.isMonitoring
      const originalIsMonitoring = TransactionService.isMonitoring;
      const mockIsMonitoring = createMock(true);
      TransactionService.isMonitoring = mockIsMonitoring as any;
      
      // Return cleanup function
      React.useEffect(() => {
        return () => {
          TransactionService.getTransactions = originalGetTransactions;
          AccountStorage.getCurrentAccount = originalGetCurrentAccount;
          TransactionService.isMonitoring = originalIsMonitoring;
        };
      }, []);
      
      return <Story />;
    },
  ],
};

// Show a mix of token and contract transactions
export const MixedTransactionTypes: Story = {
  parameters: {
    mockData: {
      transactions: [
        // Token transactions
        {
          action: 'send' as TokenAction,
          token: {
            symbol: 'ETH',
            name: 'Ethereum',
            logo: 'https://raw.githubusercontent.com/Uniswap/assets/master/blockchains/ethereum/assets/0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2/logo.png',
            amount: 1.5,
            decimals: 18,
            address: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2',
            price: 3500,
          },
          timestamp: Date.now() - 1000000,
          status: 'success',
          txHash: `0x${Math.random().toString(16).slice(2, 66)}`,
          to: `0x${Math.random().toString(16).slice(2, 42)}`,
        },
        {
          action: 'shield' as TokenAction,
          token: {
            symbol: 'USDC',
            name: 'USD Coin',
            logo: 'https://raw.githubusercontent.com/Uniswap/assets/master/blockchains/ethereum/assets/0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48/logo.png',
            amount: 100.0,
            decimals: 6,
            address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
            price: 1.0,
          },
          timestamp: Date.now() - 2000000,
          status: 'success',
          txHash: `0x${Math.random().toString(16).slice(2, 66)}`,
        },
        // Contract call transactions
        {
          action: '' as TokenAction,
          token: null,
          timestamp: Date.now() - 3000000,
          status: 'success',
          txHash: `0x${Math.random().toString(16).slice(2, 66)}`,
        },
        {
          action: '' as TokenAction,
          token: null,
          timestamp: Date.now() - 4000000,
          status: 'failed',
          txHash: `0x${Math.random().toString(16).slice(2, 66)}`,
          error: 'Contract execution reverted',
        },
        // Active transaction
        {
          action: '' as TokenAction,
          token: null,
          timestamp: Date.now() - 100000,
          status: 'pending',
          txHash: `0x${Math.random().toString(16).slice(2, 66)}`,
          queueId: `queue-active-1`,
          detailedStatus: 'proving',
          progress: 60,
          startTime: Date.now() - 100000,
          estimatedDuration: 180000,
        },
      ],
    },
  },
  decorators: [
    (Story, context) => {
      // Mock TransactionService.getTransactions
      const mockGetTransactions = createMock(Promise.resolve(context.parameters.mockData.transactions));
      TransactionService.getTransactions = mockGetTransactions as any;
      
      // Mock AccountStorage
      const originalGetCurrentAccount = AccountStorage.getCurrentAccount;
      const mockGetCurrentAccount = createMock({
        completeAddress: '0x1234567890abcdef1234567890abcdef12345678',
        transactions: context.parameters.mockData.transactions,
      });
      AccountStorage.getCurrentAccount = mockGetCurrentAccount as any;
      
      // Return cleanup function
      React.useEffect(() => {
        return () => {
          TransactionService.getTransactions = originalGetTransactions;
          AccountStorage.getCurrentAccount = originalGetCurrentAccount;
        };
      }, []);
      
      return <Story />;
    },
  ],
};

// Show an empty transaction list
export const EmptyTransactions: Story = {
  parameters: {
    mockData: {
      transactions: [],
    },
  },
  decorators: [
    (Story, context) => {
      // Mock TransactionService.getTransactions
      const mockGetTransactions = createMock(Promise.resolve([]));
      TransactionService.getTransactions = mockGetTransactions as any;
      
      // Mock AccountStorage
      const originalGetCurrentAccount = AccountStorage.getCurrentAccount;
      const mockGetCurrentAccount = createMock({
        completeAddress: '0x1234567890abcdef1234567890abcdef12345678',
        transactions: [],
      });
      AccountStorage.getCurrentAccount = mockGetCurrentAccount as any;
      
      // Return cleanup function
      React.useEffect(() => {
        return () => {
          TransactionService.getTransactions = originalGetTransactions;
          AccountStorage.getCurrentAccount = originalGetCurrentAccount;
        };
      }, []);
      
      return <Story />;
    },
  ],
};

// Show transactions with errors
export const FailedTransactions: Story = {
  parameters: {
    mockData: {
      transactions: createMockTransactions(10, { status: 'failed', error: 'Transaction reverted: execution error' }),
    },
  },
  decorators: [
    (Story, context) => {
      // Mock TransactionService.getTransactions
      const mockGetTransactions = createMock(Promise.resolve(context.parameters.mockData.transactions));
      TransactionService.getTransactions = mockGetTransactions as any;
      
      // Mock AccountStorage
      const originalGetCurrentAccount = AccountStorage.getCurrentAccount;
      const mockGetCurrentAccount = createMock({
        completeAddress: '0x1234567890abcdef1234567890abcdef12345678',
        transactions: context.parameters.mockData.transactions,
      });
      AccountStorage.getCurrentAccount = mockGetCurrentAccount as any;
      
      // Return cleanup function
      React.useEffect(() => {
        return () => {
          TransactionService.getTransactions = originalGetTransactions;
          AccountStorage.getCurrentAccount = originalGetCurrentAccount;
        };
      }, []);
      
      return <Story />;
    },
  ],
};

// Story with many transactions to test pagination
export const PaginationTest: Story = {
  parameters: {
    mockData: {
      transactions: createMockTransactions(50),
    },
  },
  decorators: [
    (Story, context) => {
      // Mock TransactionService.getTransactions
      const mockGetTransactions = createMock(Promise.resolve(context.parameters.mockData.transactions));
      TransactionService.getTransactions = mockGetTransactions as any;
      
      // Mock AccountStorage
      const originalGetCurrentAccount = AccountStorage.getCurrentAccount;
      const mockGetCurrentAccount = createMock({
        completeAddress: '0x1234567890abcdef1234567890abcdef12345678',
        transactions: context.parameters.mockData.transactions,
      });
      AccountStorage.getCurrentAccount = mockGetCurrentAccount as any;
      
      // Return cleanup function
      React.useEffect(() => {
        return () => {
          TransactionService.getTransactions = originalGetTransactions;
          AccountStorage.getCurrentAccount = originalGetCurrentAccount;
        };
      }, []);
      
      return <Story />;
    },
  ],
}; 
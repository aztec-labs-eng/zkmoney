import React, { useEffect } from 'react';
import { Meta, StoryObj } from '@storybook/react';
import { TransactionToastContainer } from '../components/TransactionToastContainer';
import { TransactionQueueService, TransactionQueueItem } from '../backend/services/TransactionQueueService';

// Create a mock TransactionQueueService
class MockTransactionQueueService extends TransactionQueueService {
  constructor(initialQueue: TransactionQueueItem[] = []) {
    super();
    this.mockQueue = initialQueue;
  }

  private mockQueue: TransactionQueueItem[] = [];

  getQueue() {
    return [...this.mockQueue];
  }

  addToQueue(description: string, estimatedDuration?: number) {
    const id = `mock-${Math.random().toString(36).substring(2, 9)}`;
    const item: TransactionQueueItem = {
      id,
      description,
      status: 'pending',
      progress: 0,
      startTime: Date.now(),
      estimatedDuration,
    };
    
    this.mockQueue.push(item);
    this.emit('queueUpdated', this.getQueue());
    return id;
  }

  updateStatus(
    id: string,
    status: TransactionQueueItem['status'],
    progress?: number,
    error?: string,
    txHash?: string,
  ) {
    const item = this.mockQueue.find((item) => item.id === id);
    if (!item) return;

    item.status = status;
    if (progress !== undefined) item.progress = progress;
    if (error) item.error = error;
    if (txHash) item.txHash = txHash;

    if (status === 'success' || status === 'failed') {
      item.endTime = Date.now();
      this.emit('transactionComplete', { ...item });
    }

    this.emit('queueUpdated', this.getQueue());
  }

  removeFromQueue(id: string) {
    this.mockQueue = this.mockQueue.filter((item) => item.id !== id);
    this.emit('queueUpdated', this.getQueue());
  }

  // Add method to set the entire queue for testing
  setMockQueue(queue: TransactionQueueItem[]) {
    this.mockQueue = [...queue];
    this.emit('queueUpdated', this.getQueue());
  }
}

const meta: Meta<typeof TransactionToastContainer> = {
  title: 'Components/TransactionToastContainer',
  component: TransactionToastContainer,
  parameters: {
    layout: 'fullscreen',
  },
};

export default meta;
type Story = StoryObj<typeof TransactionToastContainer>;

// Wrapper component to provide the mock service and demonstrate interactions
const TransactionToastContainerWithMock = ({ initialTransactions = [] }: { initialTransactions?: TransactionQueueItem[] }) => {
  const mockService = React.useMemo(() => new MockTransactionQueueService(initialTransactions), []);

  useEffect(() => {
    // Set initial queue
    if (initialTransactions.length > 0) {
      mockService.setMockQueue(initialTransactions);
    }

    // Clean up
    return () => {
      mockService.removeAllListeners();
    };
  }, [mockService, initialTransactions]);

  return <TransactionToastContainer transactionQueueService={mockService} />;
};

// Generate sample transactions at different stages
const generateSampleTransactions = (): TransactionQueueItem[] => {
  const now = Date.now();
  
  return [
    {
      id: 'tx-pending-123',
      description: 'Send 5 ETH',
      status: 'pending',
      progress: 10,
      startTime: now - 3000,
      estimatedDuration: 180000,
    },
    {
      id: 'tx-signing-456',
      description: 'Approve Token Spending',
      status: 'signing',
      progress: 30,
      startTime: now - 15000,
      estimatedDuration: 120000,
    },
    {
      id: 'tx-proving-789',
      description: 'Swap 10 USDC for ETH',
      status: 'proving',
      progress: 55,
      startTime: now - 45000,
      estimatedDuration: 240000,
    },
    {
      id: 'tx-success-101',
      description: 'Deposit to Savings',
      status: 'success',
      progress: 100,
      startTime: now - 120000,
      endTime: now - 5000,
      txHash: '0xabcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890',
    },
    {
      id: 'tx-failed-112',
      description: 'Claim Rewards',
      status: 'failed',
      progress: 100,
      startTime: now - 90000,
      endTime: now - 30000,
      error: 'Transaction rejected: not enough gas',
    },
  ];
};

export const MultipleToasts: Story = {
  render: () => <TransactionToastContainerWithMock initialTransactions={generateSampleTransactions()} />,
};

export const EmptyContainer: Story = {
  render: () => <TransactionToastContainerWithMock />,
};

export const LoadingStates: Story = {
  render: function Render() {
    const mockService = React.useMemo(() => new MockTransactionQueueService(), []);
    
    useEffect(() => {
      // Add transactions that progress through stages
      const txId1 = mockService.addToQueue('Transaction 1: Loading States Demo', 120000);
      
      // Update status of transaction 1 over time
      const stages = [
        { status: 'signing', progress: 20, delay: 1000 },
        { status: 'proving', progress: 40, delay: 3000 },
        { status: 'simulating', progress: 60, delay: 5000 },
        { status: 'sending', progress: 80, delay: 7000 },
        { status: 'success', progress: 100, delay: 9000, txHash: '0x9876543210abcdef9876543210abcdef9876543210abcdef9876543210abcdef' },
      ];
      
      stages.forEach(({ status, progress, delay, txHash }, index) => {
        setTimeout(() => {
          mockService.updateStatus(txId1, status as any, progress, undefined, txHash);
        }, delay);
      });
      
      // Add a second transaction that will fail
      setTimeout(() => {
        const txId2 = mockService.addToQueue('Transaction 2: Will Fail', 60000);
        
        setTimeout(() => {
          mockService.updateStatus(txId2, 'signing', 25);
        }, 1500);
        
        setTimeout(() => {
          mockService.updateStatus(txId2, 'proving', 45);
        }, 3500);
        
        setTimeout(() => {
          mockService.updateStatus(txId2, 'failed', 100, 'Transaction failed: contract execution error');
        }, 6000);
      }, 4000);
      
      return () => {
        mockService.removeAllListeners();
      };
    }, []);
    
    return <TransactionToastContainer transactionQueueService={mockService} />;
  },
}; 
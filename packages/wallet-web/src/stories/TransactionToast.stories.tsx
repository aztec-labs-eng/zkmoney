import React from 'react';
import { Meta, StoryObj } from '@storybook/react';
import { TransactionToast } from '../components/TransactionToast';
import { TransactionQueueItem } from '../backend/services/TransactionQueueService';

const meta: Meta<typeof TransactionToast> = {
  title: 'Components/TransactionToast',
  component: TransactionToast,
  parameters: {
    layout: 'centered',
  },
  tags: ['autodocs'],
  argTypes: {
    onClose: { action: 'close clicked' },
  },
};

export default meta;
type Story = StoryObj<typeof TransactionToast>;

// Base transaction for the stories
const baseTransaction: TransactionQueueItem = {
  id: '1234-5678-9101',
  description: 'Send 10 ETH',
  status: 'pending',
  progress: 0,
  startTime: Date.now() - 5000, // Started 5 seconds ago
  estimatedDuration: 180000, // 3 minutes estimated
};

export const Pending: Story = {
  args: {
    transaction: {
      ...baseTransaction,
      status: 'pending',
      progress: 10,
    },
  },
};

export const Signing: Story = {
  args: {
    transaction: {
      ...baseTransaction,
      status: 'signing',
      progress: 40,
    },
  },
};

export const Proving: Story = {
  args: {
    transaction: {
      ...baseTransaction,
      status: 'proving',
      progress: 60,
    },
  },
};

export const Simulating: Story = {
  args: {
    transaction: {
      ...baseTransaction,
      status: 'simulating',
      progress: 80,
    },
  },
};

export const Sending: Story = {
  args: {
    transaction: {
      ...baseTransaction,
      status: 'sending',
      progress: 90,
    },
  },
};

export const Success: Story = {
  args: {
    transaction: {
      ...baseTransaction,
      status: 'success',
      progress: 100,
      txHash: '0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef',
      endTime: Date.now(),
    },
  },
};

export const Failed: Story = {
  args: {
    transaction: {
      ...baseTransaction,
      status: 'failed',
      progress: 100,
      error: 'Transaction reverted: insufficient funds',
      endTime: Date.now(),
    },
  },
};

export const FailedWithHash: Story = {
  args: {
    transaction: {
      ...baseTransaction,
      status: 'failed',
      progress: 100,
      txHash: '0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef',
      error: 'Transaction reverted on-chain',
      endTime: Date.now(),
    },
  },
};

export const LongDescription: Story = {
  args: {
    transaction: {
      ...baseTransaction,
      description: 'Complex DeFi interaction with multiple assets across multiple protocols requiring approval and execution in multiple steps',
      status: 'simulating',
      progress: 50,
    },
  },
};

export const LongRunning: Story = {
  args: {
    transaction: {
      ...baseTransaction,
      status: 'proving',
      progress: 60,
      startTime: Date.now() - 120000, // Started 2 minutes ago
    },
  },
};

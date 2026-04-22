import express from 'express';
import { fetchPrices, getPriceData } from '../services/priceService.js';
const router = express.Router();
// Get prices
router.get('/prices', (req, res) => {
    try {
        const priceData = getPriceData();
        res.json(priceData);
    }
    catch (error) {
        console.error('Error getting price data:', error);
        res.status(500).json({ error: 'Failed to get price data' });
    }
});
// Manually trigger price update (for testing)
router.post('/update-prices', async (req, res) => {
    try {
        const data = await fetchPrices();
        if (data) {
            res.json({ success: true, data: { lastUpdated: Date.now(), prices: data } });
        }
        else {
            res.status(500).json({ error: 'Failed to update price data' });
        }
    }
    catch (error) {
        console.error('Error updating price data:', error);
        res.status(500).json({ error: 'Failed to update price data' });
    }
});
export default router;
//# sourceMappingURL=priceRouter.js.map
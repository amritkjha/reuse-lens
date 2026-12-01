import express from 'express'
import { createClient } from 'redis'

const app = express()
const redis = createClient({ url: process.env.REDIS_URL })

app.get('/api/items', async (_req, res) => {
  const cached = await redis.get('items')
  res.json(cached !== null ? JSON.parse(cached) : [])
})

app.listen(process.env.PORT ?? 4000)

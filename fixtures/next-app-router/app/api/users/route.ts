import { NextResponse } from 'next/server'
import { listUsers } from '@/lib/users'

export async function GET() {
  return NextResponse.json(listUsers())
}

export async function POST(request: Request) {
  const body = await request.json()
  return NextResponse.json({ id: 2, ...body }, { status: 201 })
}

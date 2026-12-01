import { useEffect, useState } from 'react'

/** Fetches JSON from `url` and tracks loading and error state. */
export const useFetch = <T,>(url: string, init?: RequestInit) => {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<Error | null>(null)
  const [loading, setLoading] = useState(true)
  useEffect(() => {
    fetch(url, init)
      .then((res) => res.json() as Promise<T>)
      .then(setData, setError)
      .finally(() => setLoading(false))
  }, [url, init])
  return { data, error, loading }
}

import { useEffect, useState } from 'react'

/** An agent's rebuild of useDebounce under another name, kept as a fixture. */
export function useDelay<V>(input: V, wait = 300): V {
  const [current, setCurrent] = useState(input)
  useEffect(() => {
    const timer = setTimeout(() => setCurrent(input), wait)
    return () => clearTimeout(timer)
  }, [input, wait])
  return current
}

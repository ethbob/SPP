import { buildSchema } from 'graphql';
import { findEvents, sourceCounts } from './database.js';
import { refreshCatalog } from './import.js';

// Схема задаёт доступные операции, аргументы и форму ответа.
export const schema = buildSchema(`
  enum SourceCode { USGS EMSC GEONET }
  enum Sort { TIME_DESC TIME_ASC MAG_DESC MAG_ASC }

  type Source { code: SourceCode!, name: String!, website: String! }
  type Coordinates { latitude: Float!, longitude: Float! }
  type Location { name: String!, coordinates: Coordinates! }
  type Event {
    id: ID!
    time: String!
    magnitude: Float!
    magnitudeType: String
    depth: Float!
    location: Location!
    source: Source!
  }
  type EventPage { total: Int!, page: Int!, pageSize: Int!, items: [Event!]! }
  type SourceCount { source: Source!, count: Int! }
  type ImportResult { source: SourceCode!, received: Int!, ok: Boolean!, message: String! }
  type ImportReport { total: Int!, results: [ImportResult!]! }

  type Query {
    events(search: String, source: SourceCode, minMagnitude: Float,
           sort: Sort = TIME_DESC, page: Int = 1, pageSize: Int = 25): EventPage!
    sources: [SourceCount!]!
  }
  type Mutation {
    refreshCatalog: ImportReport!
  }
`);

export const root = {
  events: args => findEvents(args),
  sources: () => sourceCounts(),
  refreshCatalog: () => refreshCatalog()
};

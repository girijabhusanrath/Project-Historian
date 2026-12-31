import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { DownloadOutlined, RefreshOutlined } from '@mui/icons-material';
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  FormControl,
  InputLabel,
  MenuItem,
  Select,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField
} from '@mui/material';
import { api } from '../api/client.js';
import { LoadingState } from '../components/LoadingState.jsx';
import { PageHeader } from '../components/PageHeader.jsx';
import { formatNumber, formatTimestamp } from '../utils/format.js';

function AlertTable({ alerts }) {
  return (
    <TableContainer component={Card}>
      <Table size="small">
        <TableHead>
          <TableRow>
            <TableCell>Time</TableCell>
            <TableCell>Plant / Device</TableCell>
            <TableCell>Parameter</TableCell>
            <TableCell>Level</TableCell>
            <TableCell>Value</TableCell>
            <TableCell>Message</TableCell>
            <TableCell>Status</TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {alerts.map((alert, index) => (
            <TableRow key={`${alert.parameterId}-${alert.time}-${alert.alertLevel}-${index}`}>
              <TableCell>{formatTimestamp(alert.time)}</TableCell>
              <TableCell>
                {alert.plantName} / {alert.deviceName}
              </TableCell>
              <TableCell>
                {alert.paramName} {alert.unit ? `(${alert.unit})` : ''}
              </TableCell>
              <TableCell>
                <Chip
                  size="small"
                  color={alert.alertLevel.includes('HIGH') ? 'error' : 'warning'}
                  label={alert.alertLevel}
                />
              </TableCell>
              <TableCell>{formatNumber(alert.triggerValue)}</TableCell>
              <TableCell>{alert.message || '—'}</TableCell>
              <TableCell>
                <Chip
                  size="small"
                  label={alert.status}
                  color={alert.status === 'ACTIVE' ? 'error' : 'success'}
                />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableContainer>
  );
}

function PlantFilter({ value, onChange }) {
  const plantsQuery = useQuery({ queryKey: ['plants'], queryFn: () => api.get('/plants') });
  const options = (plantsQuery.data?.plants ?? [])
    .filter((plant) => plant.allowed)
    .map((plant) => plant.plantName);
  return (
    <Autocomplete
      options={options}
      value={value || null}
      onChange={(_event, next) => onChange(next ?? '')}
      renderInput={(params) => <TextField {...params} label="Plant (all authorized if empty)" />}
    />
  );
}

export function CurrentAlertsPage() {
  const [plantName, setPlantName] = useState('');
  const query = useQuery({
    queryKey: ['active-alerts', plantName],
    queryFn: () =>
      api.get(`/alerts/active${plantName ? `?plantName=${encodeURIComponent(plantName)}` : ''}`),
    refetchInterval: 15_000
  });
  return (
    <>
      <PageHeader
        title="Current Active Alerts"
        description="One latest unresolved live alert per parameter. Historical backfill does not alter this current view."
        action={
          <Button startIcon={<RefreshOutlined />} onClick={() => query.refetch()}>
            Refresh
          </Button>
        }
      />
      <Card sx={{ mb: 2 }}>
        <CardContent>
          <PlantFilter value={plantName} onChange={setPlantName} />
        </CardContent>
      </Card>
      {query.isLoading ? (
        <LoadingState />
      ) : query.isError ? (
        <Alert severity="error">{query.error.message}</Alert>
      ) : (
        <AlertTable alerts={query.data.alerts} />
      )}
    </>
  );
}

export function AlertRecordsPage() {
  const [plantName, setPlantName] = useState('');
  const [status, setStatus] = useState('');
  const [alertLevel, setAlertLevel] = useState('');
  const [filters, setFilters] = useState({});
  const body = useMemo(
    () => ({
      plantName: filters.plantName || undefined,
      status: filters.status || undefined,
      alertLevel: filters.alertLevel || undefined,
      limit: 500
    }),
    [filters]
  );
  const query = useQuery({
    queryKey: ['alert-records', body],
    queryFn: () => api.post('/alerts/records', body)
  });
  const search = () => setFilters({ plantName, status, alertLevel });
  const download = (format) =>
    api.download('/exports/alerts', { ...body, format }, `alert-records.${format}`);
  return (
    <>
      <PageHeader
        title="Alert Records"
        description="Complete alert history for your authorized plants, including automatically resolved entries."
        action={
          <Stack direction="row" spacing={1}>
            <Button
              startIcon={<DownloadOutlined />}
              disabled={!query.data?.alerts?.length}
              onClick={() => download('csv')}
            >
              CSV
            </Button>
            <Button disabled={!query.data?.alerts?.length} onClick={() => download('xlsx')}>
              XLSX
            </Button>
          </Stack>
        }
      />
      <Card sx={{ mb: 2 }}>
        <CardContent>
          <Stack direction={{ xs: 'column', md: 'row' }} spacing={2}>
            <Box sx={{ minWidth: 260, flex: 1 }}>
              <PlantFilter value={plantName} onChange={setPlantName} />
            </Box>
            <FormControl sx={{ minWidth: 160 }}>
              <InputLabel>Status</InputLabel>
              <Select
                label="Status"
                value={status}
                onChange={(event) => setStatus(event.target.value)}
              >
                <MenuItem value="">All</MenuItem>
                <MenuItem value="ACTIVE">Active</MenuItem>
                <MenuItem value="RESOLVED">Resolved</MenuItem>
              </Select>
            </FormControl>
            <FormControl sx={{ minWidth: 160 }}>
              <InputLabel>Alert level</InputLabel>
              <Select
                label="Alert level"
                value={alertLevel}
                onChange={(event) => setAlertLevel(event.target.value)}
              >
                <MenuItem value="">All</MenuItem>
                {['HIGH_MAX', 'HIGH', 'LOW', 'LOW_MIN'].map((level) => (
                  <MenuItem key={level} value={level}>
                    {level}
                  </MenuItem>
                ))}
              </Select>
            </FormControl>
            <Button variant="contained" onClick={search}>
              Search
            </Button>
          </Stack>
        </CardContent>
      </Card>
      {query.isLoading ? (
        <LoadingState />
      ) : query.isError ? (
        <Alert severity="error">{query.error.message}</Alert>
      ) : (
        <AlertTable alerts={query.data.alerts} />
      )}
    </>
  );
}

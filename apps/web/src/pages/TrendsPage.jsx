import { useMemo, useState } from 'react';
import ReactECharts from 'echarts-for-react';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  DownloadOutlined,
  PlayArrowOutlined,
  RestartAltOutlined,
  ZoomInOutlined,
  ZoomOutOutlined
} from '@mui/icons-material';
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  Card,
  CardContent,
  FormControl,
  Grid,
  InputLabel,
  MenuItem,
  Select,
  Stack,
  TextField,
  Tooltip,
  Typography
} from '@mui/material';
import { api } from '../api/client.js';
import { LoadingState } from '../components/LoadingState.jsx';
import { PageHeader } from '../components/PageHeader.jsx';
import { useAutocompleteScroll } from '../components/useAutocompleteScroll.js';
import { localIsoHoursAgo, nowIso } from '../utils/format.js';

const intervalUnits = ['second', 'minute', 'hour', 'day', 'month'];
const toDateInput = (value) => value.slice(0, 16);
const clamp = (value, minimum, maximum) => Math.max(minimum, Math.min(maximum, value));
const intervalValue = (mode, amount, unit) =>
  mode === 'raw' ? 'raw' : `${amount} ${unit}${amount === 1 ? '' : 's'}`;

export function TrendsPage() {
  const plantsQuery = useQuery({ queryKey: ['plants'], queryFn: () => api.get('/plants') });
  const allowedPlants = (plantsQuery.data?.plants ?? []).filter((plant) => plant.allowed);
  const [plantNames, setPlantNames] = useState([]);
  const [selectedDevices, setSelectedDevices] = useState([]);
  const [parameters, setParameters] = useState([]);
  const plantListboxProps = useAutocompleteScroll(plantNames);
  const deviceListboxProps = useAutocompleteScroll(selectedDevices);
  const parameterListboxProps = useAutocompleteScroll(parameters);
  const [startTime, setStartTime] = useState(toDateInput(localIsoHoursAgo(1)));
  const [endTime, setEndTime] = useState(toDateInput(nowIso()));
  const [samplingMode, setSamplingMode] = useState('custom');
  const [samplingAmount, setSamplingAmount] = useState(5);
  const [samplingUnit, setSamplingUnit] = useState('minute');
  const [scaleMode, setScaleMode] = useState('independent');
  const [hiddenSeries, setHiddenSeries] = useState(new Set());
  const [zoomRange, setZoomRange] = useState({ start: 0, end: 100 });
  const devicesQuery = useQuery({
    queryKey: ['trend-devices', plantNames],
    queryFn: async () =>
      (
        await Promise.all(
          plantNames.map((plantName) => api.get(`/plants/${encodeURIComponent(plantName)}/devices`))
        )
      ).flatMap((response) =>
        response.devices.map((device) => ({ ...device, plantName: response.plantName }))
      ),
    enabled: plantNames.length > 0
  });
  const parametersQuery = useQuery({
    queryKey: ['trend-parameters', plantNames],
    queryFn: async () =>
      (
        await Promise.all(
          plantNames.map((plantName) =>
            api.get(`/plants/${encodeURIComponent(plantName)}/parameters`)
          )
        )
      ).flatMap((response) =>
        response.parameters.map((parameter) => ({ ...parameter, plantName: response.plantName }))
      ),
    enabled: plantNames.length > 0
  });
  const query = useMutation({ mutationFn: (body) => api.post('/trends/query', body) });
  const parameterOptions = useMemo(() => {
    const selectedKeys = new Set(
      selectedDevices.map((device) => `${device.plantName}\u001f${device.deviceName}`)
    );
    return (parametersQuery.data ?? []).filter((parameter) =>
      selectedKeys.has(`${parameter.plantName}\u001f${parameter.deviceName}`)
    );
  }, [parametersQuery.data, selectedDevices]);
  const sampleInterval = intervalValue(samplingMode, samplingAmount, samplingUnit);
  const body = useMemo(
    () => ({
      plantNames,
      parameterIds: parameters.map((parameter) => parameter.id),
      startTime: new Date(startTime).toISOString(),
      endTime: new Date(endTime).toISOString(),
      sampleInterval
    }),
    [plantNames, parameters, startTime, endTime, sampleInterval]
  );
  const rows = useMemo(() => query.data?.rows ?? [], [query.data]);
  const seriesByParameter = useMemo(() => {
    const groups = new Map();
    for (const row of rows) {
      const key = `${row.plantName}/${row.deviceName}/${row.paramName}`;
      const group = groups.get(key) ?? {
        key,
        name: `${row.plantName} · ${row.deviceName} · ${row.paramName}${row.unit ? ` (${row.unit})` : ''}`,
        colour: row.colour,
        data: []
      };
      if (typeof row.value === 'number') group.data.push([row.sampleTime, row.value]);
      groups.set(key, group);
    }
    return [...groups.values()];
  }, [rows]);
  const chartOption = useMemo(() => {
    // Keep series and their axis indexes stable while toggling visibility. Removing
    // series from the option can leave ECharts with stale axis indexes after a
    // hide/show cycle, causing a restored series to remain invisible.
    const independentAxes = seriesByParameter.map((_, index) => ({
      type: 'value',
      scale: true,
      position: index % 2 ? 'right' : 'left',
      offset: Math.floor(index / 2) * 46,
      axisLabel: { show: false },
      axisLine: { show: false },
      axisTick: { show: false },
      splitLine: { show: index === 0 },
      name: ''
    }));
    return {
      animation: false,
      tooltip: {
        trigger: 'axis',
        valueFormatter: (value) =>
          Number(value).toLocaleString('en-IN', { maximumFractionDigits: 4 })
      },
      grid: { left: 48, right: 16, top: 18, bottom: 62 },
      xAxis: { type: 'time' },
      dataZoom: [
        {
          type: 'inside',
          xAxisIndex: 0,
          start: zoomRange.start,
          end: zoomRange.end,
          zoomOnMouseWheel: true,
          moveOnMouseMove: true,
          moveOnMouseWheel: true,
          filterMode: 'none'
        },
        {
          type: 'slider',
          xAxisIndex: 0,
          start: zoomRange.start,
          end: zoomRange.end,
          bottom: 8,
          height: 18,
          filterMode: 'none'
        }
      ],
      yAxis: scaleMode === 'independent' ? independentAxes : { type: 'value', scale: true },
      series: seriesByParameter.map((series, index) => ({
        id: series.key,
        name: series.name,
        type: 'line',
        ...(scaleMode === 'independent' ? { yAxisIndex: index } : {}),
        showSymbol: false,
        smooth: false,
        itemStyle: { color: series.colour || undefined },
        lineStyle: { color: series.colour || undefined },
        data: hiddenSeries.has(series.key) ? [] : series.data
      }))
    };
  }, [seriesByParameter, hiddenSeries, scaleMode, zoomRange]);

  const changeZoom = (factor) => {
    setZoomRange((previous) => {
      const span = previous.end - previous.start;
      const nextSpan = clamp(span * factor, 2, 100);
      const center = (previous.start + previous.end) / 2;
      const start = clamp(center - nextSpan / 2, 0, 100 - nextSpan);
      return { start, end: start + nextSpan };
    });
  };

  const handleChartEvents = useMemo(
    () => ({
      datazoom: (event) => {
        const range = event.batch?.[0] ?? event;
        if (Number.isFinite(range.start) && Number.isFinite(range.end)) {
          setZoomRange({ start: range.start, end: range.end });
        }
      }
    }),
    []
  );
  const selectPlants = (value) => {
    setPlantNames(value);
    setSelectedDevices([]);
    setParameters([]);
  };
  const selectDevices = (value) => {
    setSelectedDevices(value);
    const keys = new Set(value.map((device) => `${device.plantName}\u001f${device.deviceName}`));
    setParameters((previous) =>
      previous.filter((parameter) =>
        keys.has(`${parameter.plantName}\u001f${parameter.deviceName}`)
      )
    );
  };

  if (plantsQuery.isLoading) return <LoadingState />;
  return (
    <>
      <PageHeader
        title="Historical Trend"
        description="Select plants, devices, and parameters. Bucketed trends return the latest original reading in each selected interval."
      />
      <Card sx={{ mb: 3 }}>
        <CardContent>
          <Grid container spacing={2} alignItems="center">
            <Grid size={{ xs: 12, md: 4 }}>
              <Autocomplete
                multiple
                disableCloseOnSelect
                filterSelectedOptions
                options={allowedPlants.map((plant) => plant.plantName)}
                value={plantNames}
                onChange={(_event, value) => selectPlants(value)}
                slotProps={plantListboxProps}
                renderInput={(params) => <TextField {...params} label="1. Search/select plants" />}
              />
            </Grid>
            <Grid size={{ xs: 12, md: 4 }}>
              <Autocomplete
                multiple
                disableCloseOnSelect
                filterSelectedOptions
                disabled={!plantNames.length}
                loading={devicesQuery.isLoading}
                options={devicesQuery.data ?? []}
                value={selectedDevices}
                isOptionEqualToValue={(option, value) =>
                  option.id === value.id && option.plantName === value.plantName
                }
                onChange={(_event, value) => selectDevices(value)}
                slotProps={deviceListboxProps}
                getOptionLabel={(option) => option.deviceName}
                groupBy={(option) => option.plantName}
                renderInput={(params) => <TextField {...params} label="2. Search/select devices" />}
              />
            </Grid>
            <Grid size={{ xs: 12, md: 4 }}>
              <Autocomplete
                multiple
                disableCloseOnSelect
                filterSelectedOptions
                disabled={!selectedDevices.length}
                loading={parametersQuery.isLoading}
                options={parameterOptions}
                value={parameters}
                isOptionEqualToValue={(option, value) => option.id === value.id}
                onChange={(_event, value) => setParameters(value)}
                slotProps={parameterListboxProps}
                getOptionLabel={(option) =>
                  `${option.paramName}${option.unit ? ` (${option.unit})` : ''}`
                }
                groupBy={(option) => `${option.plantName} / ${option.deviceName}`}
                renderInput={(params) => (
                  <TextField {...params} label="3. Search/select parameters" />
                )}
              />
            </Grid>
            <Grid size={{ xs: 12, sm: 6, md: 3 }}>
              <TextField
                label="Start time"
                type="datetime-local"
                fullWidth
                value={startTime}
                onChange={(event) => setStartTime(event.target.value)}
                slotProps={{ inputLabel: { shrink: true } }}
              />
            </Grid>
            <Grid size={{ xs: 12, sm: 6, md: 3 }}>
              <TextField
                label="End time"
                type="datetime-local"
                fullWidth
                value={endTime}
                onChange={(event) => setEndTime(event.target.value)}
                slotProps={{ inputLabel: { shrink: true } }}
              />
            </Grid>
            <Grid size={{ xs: 12, sm: 4, md: 2 }}>
              <FormControl fullWidth>
                <InputLabel>Sampling</InputLabel>
                <Select
                  label="Sampling"
                  value={samplingMode}
                  onChange={(event) => setSamplingMode(event.target.value)}
                >
                  <MenuItem value="raw">Raw</MenuItem>
                  <MenuItem value="custom">Custom interval</MenuItem>
                </Select>
              </FormControl>
            </Grid>
            {samplingMode === 'custom' && (
              <>
                <Grid size={{ xs: 6, sm: 4, md: 2 }}>
                  <TextField
                    label="Every"
                    type="number"
                    inputProps={{ min: 1, max: 999999 }}
                    fullWidth
                    value={samplingAmount}
                    onChange={(event) =>
                      setSamplingAmount(Math.max(1, Number(event.target.value) || 1))
                    }
                  />
                </Grid>
                <Grid size={{ xs: 6, sm: 4, md: 2 }}>
                  <FormControl fullWidth>
                    <InputLabel>Unit</InputLabel>
                    <Select
                      label="Unit"
                      value={samplingUnit}
                      onChange={(event) => setSamplingUnit(event.target.value)}
                    >
                      {intervalUnits.map((unit) => (
                        <MenuItem key={unit} value={unit}>
                          {unit}
                        </MenuItem>
                      ))}
                    </Select>
                  </FormControl>
                </Grid>
              </>
            )}
            <Grid size={{ xs: 12, sm: 6, md: 2 }}>
              <FormControl fullWidth>
                <InputLabel>Graph scale</InputLabel>
                <Select
                  label="Graph scale"
                  value={scaleMode}
                  onChange={(event) => setScaleMode(event.target.value)}
                >
                  <MenuItem value="independent">Independent</MenuItem>
                  <MenuItem value="shared">Shared</MenuItem>
                </Select>
              </FormControl>
            </Grid>
            <Grid size={{ xs: 12, md: samplingMode === 'custom' ? 3 : 4 }}>
              <Stack direction="row" spacing={1}>
                <Button
                  variant="contained"
                  startIcon={<PlayArrowOutlined />}
                  disabled={!parameters.length || query.isPending}
                  onClick={() => {
                    setHiddenSeries(new Set());
                    setZoomRange({ start: 0, end: 100 });
                    query.mutate(body);
                  }}
                >
                  Run trend
                </Button>
                <Button
                  variant="outlined"
                  startIcon={<DownloadOutlined />}
                  disabled={!rows.length}
                  onClick={() =>
                    api.download(
                      '/exports/trends',
                      { ...body, format: 'csv' },
                      'historical-trend.csv'
                    )
                  }
                >
                  CSV
                </Button>
                <Button
                  variant="outlined"
                  disabled={!rows.length}
                  onClick={() =>
                    api.download(
                      '/exports/trends',
                      { ...body, format: 'xlsx' },
                      'historical-trend.xlsx'
                    )
                  }
                >
                  XLSX
                </Button>
              </Stack>
            </Grid>
          </Grid>
        </CardContent>
      </Card>
      {query.error && (
        <Alert severity="error" sx={{ mb: 2 }}>
          {query.error.message}
        </Alert>
      )}
      {query.data?.truncated && (
        <Alert severity="warning" sx={{ mb: 2 }}>
          The display row limit was reached. Narrow the time range or increase sampling.
        </Alert>
      )}
      {query.isPending && <LoadingState />}
      {!query.isPending && rows.length > 0 && (
        <Card>
          <CardContent>
            <Stack
              direction="row"
              spacing={1}
              justifyContent="flex-end"
              sx={{ mb: 1 }}
              aria-label="Trend zoom controls"
            >
              <Tooltip title="Zoom in on the time range">
                <Button
                  size="small"
                  variant="outlined"
                  startIcon={<ZoomInOutlined />}
                  onClick={() => changeZoom(0.7)}
                  disabled={zoomRange.end - zoomRange.start <= 2.1}
                >
                  Zoom in
                </Button>
              </Tooltip>
              <Tooltip title="Zoom out on the time range">
                <Button
                  size="small"
                  variant="outlined"
                  startIcon={<ZoomOutOutlined />}
                  onClick={() => changeZoom(1 / 0.7)}
                  disabled={zoomRange.start === 0 && zoomRange.end === 100}
                >
                  Zoom out
                </Button>
              </Tooltip>
              <Tooltip title="Reset to the full time range">
                <Button
                  size="small"
                  variant="outlined"
                  startIcon={<RestartAltOutlined />}
                  onClick={() => setZoomRange({ start: 0, end: 100 })}
                  disabled={zoomRange.start === 0 && zoomRange.end === 100}
                >
                  Reset
                </Button>
              </Tooltip>
            </Stack>
            <Box
              sx={{
                display: 'grid',
                gridTemplateColumns: { xs: 'minmax(0, 1fr)', lg: 'minmax(0, 1fr) 280px' },
                gap: 2,
                alignItems: 'stretch'
              }}
            >
              <ReactECharts
                option={chartOption}
                onEvents={handleChartEvents}
                style={{ height: 500, width: '100%', minWidth: 0 }}
                notMerge
                lazyUpdate
              />
              <Box
                component="aside"
                aria-label="Trend parameters"
                sx={{
                  minWidth: 0,
                  maxHeight: { xs: 220, lg: 500 },
                  overflowY: 'auto',
                  borderLeft: { xs: 0, lg: 1 },
                  borderTop: { xs: 1, lg: 0 },
                  borderColor: 'divider',
                  pl: { xs: 0, lg: 2 },
                  pt: { xs: 1.5, lg: 0 }
                }}
              >
                <Typography variant="subtitle2" fontWeight={750} sx={{ mb: 1 }}>
                  Parameters ({seriesByParameter.length})
                </Typography>
                <Stack spacing={0.5}>
                  {seriesByParameter.map((series) => {
                    const hidden = hiddenSeries.has(series.key);
                    return (
                      <Tooltip title={series.name} placement="left" key={series.key}>
                        <Button
                          size="small"
                          variant={hidden ? 'text' : 'outlined'}
                          onClick={() =>
                            setHiddenSeries((previous) => {
                              const next = new Set(previous);
                              next.has(series.key) ? next.delete(series.key) : next.add(series.key);
                              return next;
                            })
                          }
                          sx={{
                            justifyContent: 'flex-start',
                            textTransform: 'none',
                            textDecoration: hidden ? 'line-through' : 'none',
                            borderColor: series.colour || 'divider',
                            color: 'text.primary',
                            overflow: 'hidden'
                          }}
                        >
                          <Box
                            component="span"
                            sx={{
                              width: 10,
                              height: 10,
                              borderRadius: '50%',
                              bgcolor: series.colour || 'primary.main',
                              flexShrink: 0,
                              mr: 1
                            }}
                          />
                          <Box
                            component="span"
                            sx={{ overflow: 'hidden', textOverflow: 'ellipsis' }}
                          >
                            {series.name}
                          </Box>
                        </Button>
                      </Tooltip>
                    );
                  })}
                </Stack>
              </Box>
            </Box>
          </CardContent>
        </Card>
      )}
    </>
  );
}

import { useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { SearchOutlined } from '@mui/icons-material';
import { useQuery } from '@tanstack/react-query';
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  Card,
  CardActionArea,
  CardContent,
  Chip,
  Grid,
  Stack,
  TextField,
  Typography
} from '@mui/material';
import { api } from '../api/client.js';
import { LoadingState } from '../components/LoadingState.jsx';
import { PageHeader } from '../components/PageHeader.jsx';

export function HomePage() {
  const navigate = useNavigate();
  const refs = useRef(new Map());
  const [searchValue, setSearchValue] = useState(null);
  const [notice, setNotice] = useState(null);
  const plantsQuery = useQuery({ queryKey: ['plants'], queryFn: () => api.get('/plants') });
  const plants = useMemo(() => plantsQuery.data?.plants ?? [], [plantsQuery.data]);
  const options = useMemo(() => plants.map((plant) => plant.plantName), [plants]);

  const locatePlant = (plantName) => {
    const plant = plants.find((item) => item.plantName === plantName);
    if (!plant) return;
    if (!plant.allowed) {
      setNotice(
        'You are not allowed to open this section. If you want to see this, please contact the digital team.'
      );
      return;
    }
    refs.current.get(plantName)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    refs.current
      .get(plantName)
      ?.animate(
        [{ transform: 'scale(1)' }, { transform: 'scale(1.03)' }, { transform: 'scale(1)' }],
        { duration: 750 }
      );
  };

  if (plantsQuery.isLoading) return <LoadingState />;
  if (plantsQuery.isError) return <Alert severity="error">{plantsQuery.error.message}</Alert>;

  return (
    <>
      <PageHeader
        title="Plant Operations"
        description="Choose a plant to view configured devices and live measurements."
        action={
          <Autocomplete
            options={options}
            value={searchValue}
            onChange={(_event, value) => setSearchValue(value)}
            renderInput={(params) => (
              <TextField {...params} label="Search plants" size="small" sx={{ minWidth: 260 }} />
            )}
            sx={{ minWidth: 280 }}
          />
        }
      />
      <Stack direction="row" justifyContent="flex-end" sx={{ mb: 2 }}>
        <Button
          startIcon={<SearchOutlined />}
          variant="outlined"
          disabled={!searchValue}
          onClick={() => locatePlant(searchValue)}
        >
          Find plant
        </Button>
      </Stack>
      {notice && (
        <Alert severity="warning" onClose={() => setNotice(null)} sx={{ mb: 2 }}>
          {notice}
        </Alert>
      )}
      <Grid container spacing={2}>
        {plants.map((plant) => (
          <Grid size={{ xs: 12, sm: 6, lg: 4 }} key={plant.id}>
            <Card
              ref={(element) => refs.current.set(plant.plantName, element)}
              sx={{
                height: '100%',
                border: 1,
                borderColor: plant.allowed ? 'divider' : 'warning.light'
              }}
            >
              <CardActionArea
                disabled={!plant.allowed}
                onClick={() =>
                  plant.allowed
                    ? navigate(`/plants/${encodeURIComponent(plant.plantName)}`)
                    : locatePlant(plant.plantName)
                }
                sx={{ height: '100%', alignItems: 'stretch' }}
              >
                <CardContent sx={{ minHeight: 132 }}>
                  <Stack direction="row" justifyContent="space-between" alignItems="flex-start">
                    <Box>
                      <Typography variant="h5" fontWeight={750}>
                        {plant.plantName}
                      </Typography>
                      <Typography color="text.secondary" sx={{ mt: 1 }}>
                        Live devices, history, alerts, and reports
                      </Typography>
                    </Box>
                    <Chip
                      label={plant.allowed ? 'Allowed' : 'Restricted'}
                      color={plant.allowed ? 'success' : 'warning'}
                      size="small"
                    />
                  </Stack>
                </CardContent>
              </CardActionArea>
            </Card>
          </Grid>
        ))}
      </Grid>
    </>
  );
}
